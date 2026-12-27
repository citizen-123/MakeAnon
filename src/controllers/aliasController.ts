import { Request, Response } from 'express';
import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../services/database';
import { getDefaultDomain, getDomainById } from '../services/domainService';
import { sendAliasVerificationEmail, sendManagementLinkEmail } from '../services/verificationService';
import { checkRateLimit, invalidateAliasCache, invalidateDomainsCache } from '../services/redis';
import { AuthenticatedRequest } from '../types';
import {
  generateAlias,
  generateManagementToken,
  generateReplyPrefix,
  createFullAliasEmail,
  createManagementUrl,
  isValidEmail,
  isValidCustomAlias,
  isDisposableEmail,
  calculateExpiresAt,
  parseExpiresInDays,
  parsePagination,
  validateOptionalText,
  getBody,
  MAX_EXPIRES_IN_DAYS,
  MIN_EXPIRES_IN_DAYS,
  MAX_LABEL_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_REASON_LENGTH,
} from '../utils/helpers';
import { encryptEmail, decryptStoredEmail, hashEmail } from '../utils/encryption';
import logger from '../utils/logger';

const MAX_ALIASES_PER_EMAIL = parseInt(process.env.MAX_ALIASES_PER_EMAIL || '10');
const MAX_ALIASES_PER_USER = parseInt(process.env.MAX_ALIASES_PER_USER || '100');
const ALIAS_CREATION_LIMIT = parseInt(process.env.ALIAS_CREATION_LIMIT_PER_HOUR || '10');
const ALIAS_CREATION_LIMIT_PER_IP = parseInt(process.env.ALIAS_CREATION_LIMIT_PER_IP_PER_HOUR || '20');
const ALLOW_CUSTOM_ALIASES = process.env.ALLOW_CUSTOM_ALIASES !== 'false';
// Verification is required unless explicitly disabled
const REQUIRE_VERIFICATION = process.env.REQUIRE_EMAIL_VERIFICATION !== 'false';
const BLOCK_DISPOSABLE = process.env.BLOCK_DISPOSABLE_EMAILS === 'true';

const MAX_BLOCK_PATTERN_LENGTH = 254;
const MAX_BLOCK_PATTERN_WILDCARDS = 5;

const ALIAS_SORT_FIELDS = new Set([
  'createdAt',
  'updatedAt',
  'alias',
  'fullAddress',
  'label',
  'forwardCount',
  'lastForwardAt',
  'expiresAt',
  'isActive',
]);

type Body = Record<string, unknown>;

/**
 * Validate label/description inputs. Returns an error message or null.
 */
function validateLabelAndDescription(label: unknown, description: unknown): string | null {
  return (
    validateOptionalText(label, 'label', MAX_LABEL_LENGTH) ||
    validateOptionalText(description, 'description', MAX_DESCRIPTION_LENGTH)
  );
}

const EXPIRES_IN_ERROR = `expiresIn must be an integer number of days between ${MIN_EXPIRES_IN_DAYS} and ${MAX_EXPIRES_IN_DAYS}, or null`;

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

/**
 * Compute disabledAt transitions when isActive changes:
 * - deactivating sets disabledAt (drives 30-day auto-deletion)
 * - activating clears it
 */
function disabledAtTransition(wasActive: boolean, isActive: boolean | undefined): Date | null | undefined {
  if (isActive === undefined) return undefined;
  if (isActive === false && wasActive) return new Date();
  if (isActive === true && !wasActive) return null;
  return undefined;
}

interface EncryptedAliasFields {
  id: string;
  destinationEmail: string;
  destinationIv: string | null;
  destinationSalt: string | null;
  destinationAuthTag: string | null;
  destinationHash: string | null;
  isEncrypted: boolean;
}

/**
 * Strip encryption fields and decrypt destination email for API response
 */
function decryptAliasForResponse<T extends EncryptedAliasFields>(
  alias: T
): Omit<T, 'destinationIv' | 'destinationSalt' | 'destinationAuthTag' | 'isEncrypted' | 'destinationHash'> & {
  destinationEmail: string;
} {
  const destinationEmail = decryptStoredEmail(
    {
      ciphertext: alias.destinationEmail,
      iv: alias.destinationIv,
      salt: alias.destinationSalt,
      authTag: alias.destinationAuthTag,
      isEncrypted: alias.isEncrypted,
    },
    alias.id
  );

  const { destinationIv: _iv, destinationSalt: _salt, destinationAuthTag: _tag, isEncrypted: _enc, destinationHash: _hash, ...safeAlias } = alias;
  return { ...safeAlias, destinationEmail };
}

class ClientError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Validate fields shared between public and private alias creation.
 */
function validateCreateFields(body: Body): { error?: string; expiryDays: number | null } {
  const { domainId, customAlias, label, description, expiresIn } = body;

  if (domainId !== undefined && domainId !== null && typeof domainId !== 'string') {
    return { error: 'Invalid domain selected', expiryDays: null };
  }
  if (customAlias !== undefined && customAlias !== null && typeof customAlias !== 'string') {
    return { error: 'Invalid alias format', expiryDays: null };
  }
  const textError = validateLabelAndDescription(label, description);
  if (textError) {
    return { error: textError, expiryDays: null };
  }
  const expiry = parseExpiresInDays(expiresIn);
  if (!expiry.valid) {
    return { error: EXPIRES_IN_ERROR, expiryDays: null };
  }
  if (customAlias) {
    if (!ALLOW_CUSTOM_ALIASES) {
      return { error: 'Custom aliases are not allowed', expiryDays: null };
    }
    if (!isValidCustomAlias(customAlias)) {
      return {
        error: 'Invalid or reserved alias. Use 4-32 alphanumeric characters, dots, hyphens, or underscores.',
        expiryDays: null,
      };
    }
  }
  return { expiryDays: expiry.days };
}

/**
 * Pick and reserve an alias name inside a transaction.
 */
async function resolveAliasName(
  tx: Prisma.TransactionClient,
  customAlias: string | undefined,
  domainId: string
): Promise<string> {
  if (customAlias) {
    const normalized = customAlias.toLowerCase();
    const existing = await tx.alias.findFirst({
      where: { alias: normalized, domainId },
    });
    if (existing) {
      throw new ClientError(409, 'This alias is already taken. Please choose a different one.');
    }
    return normalized;
  }

  for (let attempts = 0; attempts < 10; attempts++) {
    const candidate = generateAlias();
    const existing = await tx.alias.findFirst({
      where: { alias: candidate, domainId },
    });
    if (!existing) return candidate;
  }
  throw new ClientError(500, 'Failed to generate unique alias. Please try again.');
}

function handleCreateError(error: unknown, res: Response, logLabel: string): void {
  if (error instanceof ClientError) {
    res.status(error.status).json({ success: false, error: error.message });
    return;
  }
  const code = (error as { code?: string })?.code;
  if (code === 'P2002') {
    res.status(409).json({
      success: false,
      error: 'This alias is already taken. Please choose a different one.',
    });
    return;
  }
  if (code === 'P2034') {
    res.status(409).json({
      success: false,
      error: 'Too many concurrent requests. Please try again.',
    });
    return;
  }
  logger.error(`${logLabel} error:`, error);
  res.status(500).json({
    success: false,
    error: 'Failed to create alias',
  });
}

// ============================================================================
// Public Alias Creation (No Auth Required)
// ============================================================================

/**
 * Create a public alias - no authentication required
 * Only requires destination email and optionally a custom alias
 */
export async function createPublicAlias(req: Request, res: Response): Promise<void> {
  try {
    const body = getBody(req);
    const { destinationEmail, domainId, customAlias, label, description } = body;

    // Per-IP creation limit (checked first so varying the destination doesn't help)
    const ipLimit = await checkRateLimit(`alias:create:ip:${req.ip || 'unknown'}`, ALIAS_CREATION_LIMIT_PER_IP, 3600);
    if (!ipLimit.allowed) {
      res.status(429).json({
        success: false,
        error: 'Too many aliases created. Please try again later.',
        retryAfter: Math.ceil((ipLimit.resetAt.getTime() - Date.now()) / 1000),
      });
      return;
    }

    if (!isValidEmail(destinationEmail)) {
      res.status(400).json({
        success: false,
        error: 'Please provide a valid destination email address',
      });
      return;
    }

    const common = validateCreateFields(body);
    if (common.error) {
      res.status(400).json({ success: false, error: common.error });
      return;
    }

    const email = destinationEmail.toLowerCase();

    if (BLOCK_DISPOSABLE && isDisposableEmail(email)) {
      res.status(400).json({
        success: false,
        error: 'Disposable email addresses are not allowed',
      });
      return;
    }

    const emailHash = hashEmail(email);

    // Rate limiting per destination email (keyed by hash - no plaintext in Redis)
    const rateLimit = await checkRateLimit(`alias:create:${emailHash}`, ALIAS_CREATION_LIMIT, 3600);
    if (!rateLimit.allowed) {
      res.status(429).json({
        success: false,
        error: 'Too many aliases created. Please try again later.',
        retryAfter: Math.ceil((rateLimit.resetAt.getTime() - Date.now()) / 1000),
      });
      return;
    }

    // Get domain (public aliases may only use active, public domains)
    const domain = domainId
      ? await getDomainById(domainId as string, { activeOnly: true, publicOnly: true })
      : await getDefaultDomain();
    if (!domain) {
      res.status(400).json({
        success: false,
        error: 'Invalid domain selected',
      });
      return;
    }

    const managementToken = generateManagementToken();
    const replyPrefix = generateReplyPrefix();
    const aliasId = crypto.randomUUID();
    const encryptedData = encryptEmail(email, aliasId);

    // Serializable transaction prevents concurrent bursts from exceeding MAX_ALIASES_PER_EMAIL
    const newAlias = await prisma.$transaction(
      async (tx) => {
        const existingCount = await tx.alias.count({
          where: {
            destinationHash: emailHash,
            isPrivate: false,
            OR: [{ isActive: true }, { emailVerified: false }],
          },
        });
        if (existingCount >= MAX_ALIASES_PER_EMAIL) {
          throw new ClientError(
            400,
            'Unable to create an alias for this address right now. Please try again later or create an account.'
          );
        }

        const aliasName = await resolveAliasName(tx, (customAlias as string) || undefined, domain.id);
        const fullAddress = createFullAliasEmail(aliasName, domain.domain);

        const created = await tx.alias.create({
          data: {
            id: aliasId,
            alias: aliasName,
            domainId: domain.id,
            fullAddress,
            destinationEmail: encryptedData.ciphertext,
            destinationIv: encryptedData.iv,
            destinationSalt: encryptedData.salt,
            destinationAuthTag: encryptedData.authTag,
            destinationHash: emailHash,
            isEncrypted: true,
            emailVerified: !REQUIRE_VERIFICATION,
            label: (label as string | null | undefined) || null,
            description: (description as string | null | undefined) || null,
            isActive: !REQUIRE_VERIFICATION,
            isPrivate: false,
            managementToken,
            replyPrefix,
            replyEnabled: false,
            expiresAt: common.expiryDays ? calculateExpiresAt(common.expiryDays) : null,
          },
          include: {
            domain: {
              select: { id: true, domain: true },
            },
          },
        });

        await tx.domain.update({
          where: { id: domain.id },
          data: { aliasCount: { increment: 1 } },
        });

        return created;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );

    await Promise.all([
      invalidateAliasCache(newAlias.fullAddress),
      invalidateDomainsCache(),
    ]);

    const emailSent = REQUIRE_VERIFICATION
      ? await sendAliasVerificationEmail(email, newAlias.fullAddress, newAlias.id)
      : await sendManagementLinkEmail(email, newAlias.fullAddress, createManagementUrl(managementToken));

    if (!emailSent) {
      logger.warn(
        `Failed to send ${REQUIRE_VERIFICATION ? 'verification' : 'management link'} email for public alias ${newAlias.fullAddress}`
      );
    }

    logger.info(`Public alias created: ${newAlias.fullAddress} -> [encrypted]`);

    res.status(201).json({
      success: true,
      data: {
        id: newAlias.id,
        alias: newAlias.alias,
        fullAddress: newAlias.fullAddress,
        domain: newAlias.domain,
        destinationEmail: email,
        emailVerified: newAlias.emailVerified,
        isActive: newAlias.isActive,
        label: newAlias.label,
        replyEnabled: newAlias.replyEnabled,
        createdAt: newAlias.createdAt,
        expiresAt: newAlias.expiresAt,
        managementToken,
      },
      message: REQUIRE_VERIFICATION
        ? emailSent
          ? 'Alias created! Check your inbox and verify your email within 72 hours to activate it.'
          : 'Alias created, but we failed to send the verification email. Please use the resend endpoint to try again.'
        : emailSent
          ? 'Alias created!'
          : 'Alias created, but we failed to send the management link email. Please use the resend endpoint to try again.',
    });
  } catch (error) {
    handleCreateError(error, res, 'Create public alias');
  }
}

// ============================================================================
// Alias Management via Token (No Auth Required)
// ============================================================================

/**
 * Get alias by management token
 */
export async function getAliasByToken(req: Request, res: Response): Promise<void> {
  try {
    const token = req.params.token as string;

    const alias = await prisma.alias.findUnique({
      where: { managementToken: token },
      include: {
        domain: { select: { id: true, domain: true } },
        emailLogs: {
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true,
            fromEmail: true,
            subject: true,
            status: true,
            createdAt: true,
          },
        },
        blockedSenders: {
          select: { id: true, email: true, reason: true },
        },
      },
    });

    if (!alias) {
      res.status(404).json({
        success: false,
        error: 'Alias not found or invalid management token',
      });
      return;
    }

    const safeAlias = decryptAliasForResponse(alias);

    // Calculate scheduled deletion info
    let scheduledDeletion: { date: string; reason: string } | null = null;

    if (!alias.emailVerified) {
      // Unverified aliases are deleted 72 hours after creation
      const deletionDate = new Date(alias.createdAt);
      deletionDate.setHours(deletionDate.getHours() + 72);
      scheduledDeletion = {
        date: deletionDate.toISOString(),
        reason: 'Unverified alias (72 hours after creation)',
      };
    } else if (!alias.isActive && alias.disabledAt) {
      // Disabled aliases are deleted 30 days after being disabled
      const deletionDate = new Date(alias.disabledAt);
      deletionDate.setDate(deletionDate.getDate() + 30);
      scheduledDeletion = {
        date: deletionDate.toISOString(),
        reason: 'Disabled alias (30 days after disabling)',
      };
    }

    res.json({
      success: true,
      data: {
        ...safeAlias,
        scheduledDeletion,
      },
    });
  } catch (error) {
    logger.error('Get alias by token error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get alias',
    });
  }
}

/**
 * Update alias via management token
 */
export async function updateAliasByToken(req: Request, res: Response): Promise<void> {
  try {
    const token = req.params.token as string;
    const { label, description, isActive, replyEnabled } = getBody(req);

    const textError = validateLabelAndDescription(label, description);
    if (textError) {
      res.status(400).json({ success: false, error: textError });
      return;
    }
    if (!isOptionalBoolean(isActive) || !isOptionalBoolean(replyEnabled)) {
      res.status(400).json({ success: false, error: 'isActive and replyEnabled must be booleans' });
      return;
    }
    if (replyEnabled === true) {
      res.status(400).json({ success: false, error: 'Replies are not supported' });
      return;
    }

    const alias = await prisma.alias.findUnique({
      where: { managementToken: token },
    });

    if (!alias) {
      res.status(404).json({
        success: false,
        error: 'Alias not found or invalid management token',
      });
      return;
    }

    if (isActive === true && !alias.emailVerified) {
      res.status(403).json({
        success: false,
        error: 'Please verify the destination email address before activating this alias',
      });
      return;
    }

    // Track disabledAt for auto-deletion scheduling
    const disabledAt = disabledAtTransition(alias.isActive, isActive as boolean | undefined);

    const updated = await prisma.alias.update({
      where: { id: alias.id },
      data: {
        ...(label !== undefined && { label: (label as string | null) || null }),
        ...(description !== undefined && { description: (description as string | null) || null }),
        ...(isActive !== undefined && { isActive: isActive as boolean }),
        ...(replyEnabled !== undefined && { replyEnabled: replyEnabled as boolean }),
        ...(disabledAt !== undefined && { disabledAt }),
      },
      include: {
        domain: { select: { id: true, domain: true } },
      },
    });

    await invalidateAliasCache(alias.fullAddress);

    logger.info(`Alias updated via token: ${updated.fullAddress}`);

    res.json({
      success: true,
      data: decryptAliasForResponse(updated),
      message: 'Alias updated successfully',
    });
  } catch (error) {
    logger.error('Update alias by token error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update alias',
    });
  }
}

/**
 * Delete alias via management token
 */
export async function deleteAliasByToken(req: Request, res: Response): Promise<void> {
  try {
    const token = req.params.token as string;

    const alias = await prisma.alias.findUnique({
      where: { managementToken: token },
    });

    if (!alias) {
      res.status(404).json({
        success: false,
        error: 'Alias not found or invalid management token',
      });
      return;
    }

    await prisma.$transaction(async (tx) => {
      await tx.alias.delete({ where: { id: alias.id } });
      await tx.domain.update({
        where: { id: alias.domainId },
        data: { aliasCount: { decrement: 1 } },
      });
    });

    await Promise.all([
      invalidateAliasCache(alias.fullAddress),
      invalidateDomainsCache(),
    ]);

    logger.info(`Alias deleted via token: ${alias.fullAddress}`);

    res.json({
      success: true,
      message: 'Alias deleted successfully',
    });
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2025') {
      res.status(404).json({
        success: false,
        error: 'Alias not found or invalid management token',
      });
      return;
    }
    logger.error('Delete alias by token error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete alias',
    });
  }
}

/**
 * Validate a glob-style email pattern (e.g., *@spam.com, spammer@*).
 * Expects consecutive '*' to already be collapsed.
 */
export function isValidEmailPattern(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > MAX_BLOCK_PATTERN_LENGTH) return false;
  if (!pattern.includes('@')) return false;
  if (!pattern.includes('*') && !pattern.includes('?')) return false;
  if ((pattern.match(/\*/g) || []).length > MAX_BLOCK_PATTERN_WILDCARDS) return false;
  return /^[a-zA-Z0-9._%+\-*?@]+$/.test(pattern);
}

/**
 * Normalize a block pattern: lowercase and collapse runs of '*' into one
 */
export function normalizeBlockPattern(pattern: string): string {
  return pattern.toLowerCase().replace(/\*+/g, '*');
}

/**
 * Block a sender for an alias
 */
export async function blockSender(req: Request, res: Response): Promise<void> {
  try {
    const token = req.params.token as string;
    const { email: rawEmail, reason, isPattern } = getBody(req);

    if (!rawEmail || typeof rawEmail !== 'string' || rawEmail.length > MAX_BLOCK_PATTERN_LENGTH) {
      res.status(400).json({
        success: false,
        error: 'Please provide an email address or pattern to block',
      });
      return;
    }

    const reasonError = validateOptionalText(reason, 'reason', MAX_REASON_LENGTH);
    if (reasonError) {
      res.status(400).json({ success: false, error: reasonError });
      return;
    }

    const email = isPattern ? normalizeBlockPattern(rawEmail) : rawEmail.toLowerCase();

    if (isPattern) {
      if (!isValidEmailPattern(email)) {
        res.status(400).json({
          success: false,
          error: `Invalid pattern. Use up to ${MAX_BLOCK_PATTERN_WILDCARDS} * or ? wildcards with a valid email format (e.g., *@spam.com)`,
        });
        return;
      }
    } else if (!isValidEmail(email)) {
      res.status(400).json({
        success: false,
        error: 'Please provide a valid email address to block',
      });
      return;
    }

    const alias = await prisma.alias.findUnique({
      where: { managementToken: token },
    });

    if (!alias) {
      res.status(404).json({
        success: false,
        error: 'Alias not found or invalid management token',
      });
      return;
    }

    const blocked = await prisma.blockedSender.upsert({
      where: {
        aliasId_email: {
          aliasId: alias.id,
          email,
        },
      },
      create: {
        aliasId: alias.id,
        email,
        isPattern: !!isPattern,
        reason: (reason as string | null | undefined) || null,
      },
      update: {
        isPattern: !!isPattern,
        reason: (reason as string | null | undefined) || null,
      },
    });

    // Blocked senders are part of the cached alias record used by the mail path
    await invalidateAliasCache(alias.fullAddress);

    logger.info(`Sender blocked for ${alias.fullAddress}`);

    res.json({
      success: true,
      data: blocked,
      message: 'Sender blocked successfully',
    });
  } catch (error) {
    logger.error('Block sender error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to block sender',
    });
  }
}

/**
 * Unblock a sender
 */
export async function unblockSender(req: Request, res: Response): Promise<void> {
  try {
    const token = req.params.token as string;
    const senderId = req.params.senderId as string;

    const alias = await prisma.alias.findUnique({
      where: { managementToken: token },
    });

    if (!alias) {
      res.status(404).json({
        success: false,
        error: 'Alias not found or invalid management token',
      });
      return;
    }

    await prisma.blockedSender.deleteMany({
      where: { id: senderId, aliasId: alias.id },
    });

    await invalidateAliasCache(alias.fullAddress);

    res.json({
      success: true,
      message: 'Sender unblocked successfully',
    });
  } catch (error) {
    logger.error('Unblock sender error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to unblock sender',
    });
  }
}

// ============================================================================
// Authenticated Alias Management (For Private Aliases)
// ============================================================================

/**
 * Create a private alias (requires authentication)
 */
export async function createPrivateAlias(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = req.user!.id;
    const body = getBody(req);
    const { destinationEmail, domainId, customAlias, label, description } = body;

    if (destinationEmail !== undefined && destinationEmail !== null && destinationEmail !== '') {
      if (!isValidEmail(destinationEmail)) {
        res.status(400).json({
          success: false,
          error: 'Please provide a valid destination email address',
        });
        return;
      }
      if (BLOCK_DISPOSABLE && isDisposableEmail(destinationEmail)) {
        res.status(400).json({
          success: false,
          error: 'Disposable email addresses are not allowed',
        });
        return;
      }
    }

    const common = validateCreateFields(body);
    if (common.error) {
      res.status(400).json({ success: false, error: common.error });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        emailHash: true,
        emailIv: true,
        emailSalt: true,
        emailAuthTag: true,
        isEmailEncrypted: true,
        emailVerified: true,
        maxAliases: true,
      },
    });

    if (!user) {
      res.status(404).json({
        success: false,
        error: 'User not found',
      });
      return;
    }

    const fallbackEmail = destinationEmail
      ? ''
      : decryptStoredEmail(
          {
            ciphertext: user.email,
            iv: user.emailIv,
            salt: user.emailSalt,
            authTag: user.emailAuthTag,
            isEncrypted: user.isEmailEncrypted,
          },
          userId
        );
    const email = ((destinationEmail as string) || fallbackEmail).toLowerCase();

    // Get domain (private aliases may use any active domain)
    const domain = domainId
      ? await getDomainById(domainId as string, { activeOnly: true })
      : await getDefaultDomain();
    if (!domain) {
      res.status(400).json({
        success: false,
        error: 'Invalid domain selected',
      });
      return;
    }

    const replyPrefix = generateReplyPrefix();
    const aliasId = crypto.randomUUID();
    const encryptedData = encryptEmail(email, aliasId);
    const emailHash = hashEmail(email);

    // Only skip verification when forwarding to the account's own, already
    // verified address. Any other destination must be verified by its owner.
    const ownsDestination = !!user.emailVerified && !!user.emailHash && user.emailHash === emailHash;
    const verified = !REQUIRE_VERIFICATION || ownsDestination;
    const maxAllowed = user.maxAliases || MAX_ALIASES_PER_USER;

    const newAlias = await prisma.$transaction(
      async (tx) => {
        const aliasCount = await tx.alias.count({ where: { userId } });
        if (aliasCount >= maxAllowed) {
          throw new ClientError(400, `Maximum number of aliases (${maxAllowed}) reached`);
        }

        const aliasName = await resolveAliasName(tx, (customAlias as string) || undefined, domain.id);
        const fullAddress = createFullAliasEmail(aliasName, domain.domain);

        const created = await tx.alias.create({
          data: {
            id: aliasId,
            alias: aliasName,
            domainId: domain.id,
            fullAddress,
            destinationEmail: encryptedData.ciphertext,
            destinationIv: encryptedData.iv,
            destinationSalt: encryptedData.salt,
            destinationAuthTag: encryptedData.authTag,
            destinationHash: emailHash,
            isEncrypted: true,
            emailVerified: verified,
            label: (label as string | null | undefined) || null,
            description: (description as string | null | undefined) || null,
            isActive: verified,
            isPrivate: true,
            userId,
            replyPrefix,
            replyEnabled: false,
            expiresAt: common.expiryDays ? calculateExpiresAt(common.expiryDays) : null,
          },
          include: {
            domain: { select: { id: true, domain: true } },
          },
        });

        await tx.domain.update({
          where: { id: domain.id },
          data: { aliasCount: { increment: 1 } },
        });

        return created;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );

    await Promise.all([
      invalidateAliasCache(newAlias.fullAddress),
      invalidateDomainsCache(),
    ]);

    let emailSent = true;
    if (!verified) {
      emailSent = await sendAliasVerificationEmail(email, newAlias.fullAddress, newAlias.id);
      if (!emailSent) {
        logger.warn(`Failed to send verification email for private alias ${newAlias.fullAddress}`);
      }
    }

    logger.info(`Private alias created: ${newAlias.fullAddress} for user ${userId}`);

    const { destinationIv: _iv, destinationSalt: _salt, destinationAuthTag: _tag, isEncrypted: _enc, destinationHash: _hash, ...safeAlias } = newAlias;
    res.status(201).json({
      success: true,
      data: { ...safeAlias, destinationEmail: email },
      message: verified
        ? 'Alias created successfully'
        : emailSent
          ? 'Alias created. Verify the destination email address to activate it.'
          : 'Alias created, but we failed to send the verification email. Please use the resend endpoint to try again.',
    });
  } catch (error) {
    handleCreateError(error, res, 'Create private alias');
  }
}

/**
 * Get user's aliases
 */
export async function getAliases(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = req.user!.id;
    const { sortBy, sortOrder, active } = req.query;
    const { page, limit, skip } = parsePagination(req.query.page, req.query.limit, 20, 100);

    const sortField = typeof sortBy === 'string' && ALIAS_SORT_FIELDS.has(sortBy) ? sortBy : 'createdAt';
    const sortDirection: 'asc' | 'desc' = sortOrder === 'asc' ? 'asc' : 'desc';

    const where: { userId: string; isActive?: boolean } = { userId };

    if (active !== undefined) {
      if (active !== 'true' && active !== 'false') {
        res.status(400).json({ success: false, error: 'active must be true or false' });
        return;
      }
      where.isActive = active === 'true';
    }

    const [aliases, total] = await Promise.all([
      prisma.alias.findMany({
        where,
        orderBy: { [sortField]: sortDirection },
        skip,
        take: limit,
        include: {
          domain: { select: { id: true, domain: true } },
        },
      }),
      prisma.alias.count({ where }),
    ]);

    const totalPages = Math.ceil(total / limit);

    res.json({
      success: true,
      data: {
        items: aliases.map(decryptAliasForResponse),
        pagination: {
          page,
          limit,
          total,
          totalPages,
          hasNext: page < totalPages,
          hasPrev: page > 1,
        },
      },
    });
  } catch (error) {
    logger.error('Get aliases error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get aliases',
    });
  }
}

/**
 * Get single alias by ID
 */
export async function getAlias(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = req.user!.id;
    const id = req.params.id as string;

    const alias = await prisma.alias.findFirst({
      where: { id, userId },
      include: {
        domain: { select: { id: true, domain: true } },
        emailLogs: {
          orderBy: { createdAt: 'desc' },
          take: 20,
        },
        blockedSenders: true,
      },
    });

    if (!alias) {
      res.status(404).json({
        success: false,
        error: 'Alias not found',
      });
      return;
    }

    res.json({
      success: true,
      data: decryptAliasForResponse(alias),
    });
  } catch (error) {
    logger.error('Get alias error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get alias',
    });
  }
}

/**
 * Update alias
 */
export async function updateAlias(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = req.user!.id;
    const id = req.params.id as string;
    const { label, description, isActive, replyEnabled, expiresAt } = getBody(req);

    const textError = validateLabelAndDescription(label, description);
    if (textError) {
      res.status(400).json({ success: false, error: textError });
      return;
    }
    if (!isOptionalBoolean(isActive) || !isOptionalBoolean(replyEnabled)) {
      res.status(400).json({ success: false, error: 'isActive and replyEnabled must be booleans' });
      return;
    }
    if (replyEnabled === true) {
      res.status(400).json({ success: false, error: 'Replies are not supported' });
      return;
    }

    // expiresAt: null clears it; otherwise a date in the future within the max window
    let parsedExpiresAt: Date | null | undefined = undefined;
    if (expiresAt === null) {
      parsedExpiresAt = null;
    } else if (expiresAt !== undefined) {
      const date = typeof expiresAt === 'string' ? new Date(expiresAt) : null;
      const maxDate = calculateExpiresAt(MAX_EXPIRES_IN_DAYS + 1);
      if (!date || isNaN(date.getTime()) || date.getTime() <= Date.now() || date > maxDate) {
        res.status(400).json({
          success: false,
          error: `expiresAt must be null or an ISO date within ${MAX_EXPIRES_IN_DAYS} days`,
        });
        return;
      }
      parsedExpiresAt = date;
    }

    const existing = await prisma.alias.findFirst({
      where: { id, userId },
    });

    if (!existing) {
      res.status(404).json({
        success: false,
        error: 'Alias not found',
      });
      return;
    }

    if (isActive === true && !existing.emailVerified) {
      res.status(403).json({
        success: false,
        error: 'Please verify the destination email address before activating this alias',
      });
      return;
    }

    const disabledAt = disabledAtTransition(existing.isActive, isActive as boolean | undefined);

    const updated = await prisma.alias.update({
      where: { id },
      data: {
        ...(label !== undefined && { label: (label as string | null) || null }),
        ...(description !== undefined && { description: (description as string | null) || null }),
        ...(isActive !== undefined && { isActive: isActive as boolean }),
        ...(replyEnabled !== undefined && { replyEnabled: replyEnabled as boolean }),
        ...(parsedExpiresAt !== undefined && { expiresAt: parsedExpiresAt }),
        ...(disabledAt !== undefined && { disabledAt }),
      },
      include: {
        domain: { select: { id: true, domain: true } },
      },
    });

    await invalidateAliasCache(existing.fullAddress);

    logger.info(`Alias updated: ${updated.fullAddress}`);

    res.json({
      success: true,
      data: decryptAliasForResponse(updated),
      message: 'Alias updated successfully',
    });
  } catch (error) {
    logger.error('Update alias error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update alias',
    });
  }
}

/**
 * Delete alias
 */
export async function deleteAlias(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = req.user!.id;
    const id = req.params.id as string;

    const existing = await prisma.alias.findFirst({
      where: { id, userId },
    });

    if (!existing) {
      res.status(404).json({
        success: false,
        error: 'Alias not found',
      });
      return;
    }

    await prisma.$transaction(async (tx) => {
      await tx.alias.delete({ where: { id } });
      await tx.domain.update({
        where: { id: existing.domainId },
        data: { aliasCount: { decrement: 1 } },
      });
    });

    await Promise.all([
      invalidateAliasCache(existing.fullAddress),
      invalidateDomainsCache(),
    ]);

    logger.info(`Alias deleted: ${existing.fullAddress}`);

    res.json({
      success: true,
      message: 'Alias deleted successfully',
    });
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2025') {
      res.status(404).json({
        success: false,
        error: 'Alias not found',
      });
      return;
    }
    logger.error('Delete alias error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete alias',
    });
  }
}

/**
 * Toggle alias active status
 */
export async function toggleAlias(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = req.user!.id;
    const id = req.params.id as string;

    const existing = await prisma.alias.findFirst({
      where: { id, userId },
    });

    if (!existing) {
      res.status(404).json({
        success: false,
        error: 'Alias not found',
      });
      return;
    }

    const nextActive = !existing.isActive;

    if (nextActive && !existing.emailVerified) {
      res.status(403).json({
        success: false,
        error: 'Please verify the destination email address before activating this alias',
      });
      return;
    }

    const updated = await prisma.alias.update({
      where: { id },
      data: {
        isActive: nextActive,
        disabledAt: nextActive ? null : new Date(),
      },
      include: {
        domain: { select: { id: true, domain: true } },
      },
    });

    await invalidateAliasCache(existing.fullAddress);

    res.json({
      success: true,
      data: decryptAliasForResponse(updated),
      message: `Alias ${updated.isActive ? 'activated' : 'deactivated'} successfully`,
    });
  } catch (error) {
    logger.error('Toggle alias error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to toggle alias',
    });
  }
}

/**
 * Get user statistics
 */
export async function getStats(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = req.user!.id;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { maxAliases: true },
    });

    const [totalAliases, activeAliases, forwardStats, recentActivity] = await Promise.all([
      prisma.alias.count({ where: { userId } }),
      prisma.alias.count({ where: { userId, isActive: true } }),
      prisma.alias.aggregate({
        where: { userId },
        _sum: { forwardCount: true },
      }),
      prisma.alias.findMany({
        where: { userId, lastForwardAt: { not: null } },
        orderBy: { lastForwardAt: 'desc' },
        take: 5,
        select: {
          id: true,
          alias: true,
          fullAddress: true,
          label: true,
          lastForwardAt: true,
          forwardCount: true,
        },
      }),
    ]);

    res.json({
      success: true,
      data: {
        totalAliases,
        activeAliases,
        inactiveAliases: totalAliases - activeAliases,
        totalForwarded: forwardStats._sum.forwardCount || 0,
        maxAliases: user?.maxAliases || MAX_ALIASES_PER_USER,
        recentActivity,
      },
    });
  } catch (error) {
    logger.error('Get stats error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get statistics',
    });
  }
}

/**
 * Get email logs for user
 */
export async function getEmailLogs(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = req.user!.id;
    const { aliasId, status } = req.query;
    const { page, limit, skip } = parsePagination(req.query.page, req.query.limit, 20, 100);

    if ((aliasId !== undefined && typeof aliasId !== 'string') || (status !== undefined && typeof status !== 'string')) {
      res.status(400).json({ success: false, error: 'Invalid filter parameters' });
      return;
    }

    const where: { userId: string; aliasId?: string; status?: string } = { userId };

    if (aliasId) where.aliasId = aliasId as string;
    if (status) where.status = status as string;

    const [logs, total] = await Promise.all([
      prisma.emailLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: {
          alias: {
            select: { alias: true, fullAddress: true, label: true },
          },
        },
      }),
      prisma.emailLog.count({ where }),
    ]);

    res.json({
      success: true,
      data: {
        items: logs,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    logger.error('Get email logs error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get email logs',
    });
  }
}
