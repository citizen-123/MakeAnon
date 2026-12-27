import { Prisma } from '@prisma/client';
import prisma from './database';
import { invalidateAliasCache, invalidateDomainsCache } from './redis';
import logger from '../utils/logger';

const BATCH_SIZE = 500;
const MAX_CONSECUTIVE_EMPTY_DELETES = 5;

/**
 * Delete all aliases matching `where`, resyncing Domain.aliasCount from actual
 * rows so concurrent deletes can never cause drift, and invalidating cached
 * mail-path lookups for every deleted address.
 */
export async function deleteAliasesWhere(where: Prisma.AliasWhereInput): Promise<number> {
  let deleted = 0;
  let consecutiveEmptyDeletes = 0;
  const affectedDomains = new Set<string>();

  for (;;) {
    const batch = await prisma.alias.findMany({
      where,
      select: { id: true, fullAddress: true, domainId: true },
      take: BATCH_SIZE,
    });
    if (batch.length === 0) break;

    const result = await prisma.alias.deleteMany({
      where: { id: { in: batch.map((a) => a.id) } },
    });
    deleted += result.count;

    if (result.count === 0) {
      // Guard against spinning if rows match `where` but remain undeletable.
      if (++consecutiveEmptyDeletes >= MAX_CONSECUTIVE_EMPTY_DELETES) break;
      if (batch.length < BATCH_SIZE) break;
      continue;
    }
    consecutiveEmptyDeletes = 0;

    for (const alias of batch) {
      affectedDomains.add(alias.domainId);
    }

    await Promise.all(batch.map((a) => invalidateAliasCache(a.fullAddress)));

    if (batch.length < BATCH_SIZE) break;
  }

  for (const domainId of affectedDomains) {
    try {
      const actualCount = await prisma.alias.count({ where: { domainId } });
      await prisma.domain.update({
        where: { id: domainId },
        data: { aliasCount: actualCount },
      });
    } catch (error) {
      logger.error('Failed to resync domain alias count:', error);
    }
  }

  if (deleted > 0) {
    await invalidateDomainsCache();
  }

  return deleted;
}

export interface CleanupSummary {
  expiredTokens: number;
  expiredAliases: number;
  unverifiedAliases: number;
  disabledAliases: number;
  oldLogs: number;
}

/**
 * Run all scheduled/manual cleanup sweeps: expired tokens, expired aliases
 * (enabled by default unless DELETE_EXPIRED_ALIASES=false), unverified aliases
 * older than 72 hours, disabled aliases older than 30 days, and old logs.
 */
export async function runCleanup(): Promise<CleanupSummary> {
  const now = new Date();

  const expiredTokensResult = await prisma.verificationToken.deleteMany({
    where: { expiresAt: { lt: now } },
  });

  let expiredAliases = 0;
  if (process.env.DELETE_EXPIRED_ALIASES !== 'false') {
    expiredAliases = await deleteAliasesWhere({ expiresAt: { lt: now } });
    if (expiredAliases > 0) {
      logger.info(`Deleted ${expiredAliases} expired aliases`);
    }
  }

  const unverifiedCutoff = new Date(now);
  unverifiedCutoff.setHours(unverifiedCutoff.getHours() - 72);
  const unverifiedAliases = await deleteAliasesWhere({
    emailVerified: false,
    createdAt: { lt: unverifiedCutoff },
  });
  if (unverifiedAliases > 0) {
    logger.info(`Deleted ${unverifiedAliases} unverified aliases (72H expiry)`);
  }

  const disabledCutoff = new Date(now);
  disabledCutoff.setDate(disabledCutoff.getDate() - 30);
  const disabledAliases = await deleteAliasesWhere({
    isActive: false,
    disabledAt: { lt: disabledCutoff },
  });
  if (disabledAliases > 0) {
    logger.info(`Deleted ${disabledAliases} disabled aliases (30D expiry)`);
  }

  let oldLogs = 0;
  const logRetentionDays = parseInt(process.env.LOG_RETENTION_DAYS || '30');
  if (logRetentionDays > 0) {
    const cutoff = new Date(now);
    cutoff.setDate(cutoff.getDate() - logRetentionDays);
    const result = await prisma.emailLog.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    oldLogs = result.count;
  }

  return {
    expiredTokens: expiredTokensResult.count,
    expiredAliases,
    unverifiedAliases,
    disabledAliases,
    oldLogs,
  };
}

/**
 * Invalidate the mail-path cache for every alias owned by a user
 * (e.g. after the user is deactivated).
 */
export async function invalidateUserAliasCaches(userId: string): Promise<void> {
  const aliases = await prisma.alias.findMany({
    where: { userId },
    select: { fullAddress: true },
  });
  await Promise.all(aliases.map((a) => invalidateAliasCache(a.fullAddress)));
}
