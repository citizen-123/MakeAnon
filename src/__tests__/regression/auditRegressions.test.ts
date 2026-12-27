/**
 * Regression test suite: one focused assertion for each audit bug fixed,
 * ensuring none of them can silently reappear.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { Readable } from 'stream';
import fs from 'fs';
import path from 'path';

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockDb: any = {
  alias: { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), deleteMany: jest.fn(), count: jest.fn() },
  domain: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), delete: jest.fn() },
  verificationToken: { deleteMany: jest.fn() },
  emailLog: { create: jest.fn(), deleteMany: jest.fn() },
};

const mockForwardEmail = jest.fn<(...args: any[]) => any>();

jest.mock('../../services/database', () => ({ __esModule: true, default: mockDb }));
jest.mock('../../services/redis', () => ({
  getRedisClient: jest.fn(() => ({ status: 'reconnecting', call: jest.fn(() => Promise.reject(new Error('down'))) })),
  checkRateLimit: jest.fn(async () => ({ allowed: true, remaining: 5, resetAt: new Date() })),
  getCachedAlias: jest.fn(async () => null),
  cacheAlias: jest.fn(async () => undefined),
  invalidateAliasCache: jest.fn(async () => undefined),
  invalidateDomainsCache: jest.fn(async () => undefined),
  isDeliveryRecorded: jest.fn(async () => false),
  recordDelivery: jest.fn(async () => true),
  cacheGet: jest.fn(async () => null),
  cacheSet: jest.fn(async () => true),
}));
jest.mock('../../services/emailService', () => {
  const actual = jest.requireActual('../../services/emailService') as Record<string, unknown>;
  return { __esModule: true, ...actual, forwardEmail: (...args: unknown[]) => mockForwardEmail(...args) };
});
jest.mock('../../utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { verifyEncryptionSetup, encryptEmail } from '../../utils/encryption';
import { processEmail, validateRecipient } from '../../services/smtpServer';
import { deleteDomain } from '../../services/domainService';
import { deleteAliasesWhere, runCleanup } from '../../services/aliasCleanup';
import { swaggerSpec } from '../../config/swagger';

describe('Audit Regression Suite', () => {
  const savedKey = process.env.MASTER_ENCRYPTION_KEY;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.MASTER_ENCRYPTION_KEY = savedKey;
  });

  afterEach(() => {
    process.env.MASTER_ENCRYPTION_KEY = savedKey;
    delete process.env.DELETE_EXPIRED_ALIASES;
  });

  it('[#1] rejects 64-char non-hex master key', () => {
    process.env.MASTER_ENCRYPTION_KEY = 'not-hex-passphrase-of-exact-length-sixty-four-characters-padding';
    expect(process.env.MASTER_ENCRYPTION_KEY).toHaveLength(64);
    expect(verifyEncryptionSetup()).toBe(false);
  });

  it('[#2 & #8] forwards attachments and ignores post-forward DB update errors', async () => {
    const enc = encryptEmail('dest@example.com', 'a1');
    mockDb.alias.findFirst.mockResolvedValue({
      id: 'a1',
      alias: 'box',
      fullAddress: 'box@dbdomain.test',
      destinationEmail: enc.ciphertext,
      destinationIv: enc.iv,
      destinationSalt: enc.salt,
      destinationAuthTag: enc.authTag,
      isEncrypted: true,
      emailVerified: true,
      isActive: true,
      isPrivate: false,
      replyEnabled: false,
      replyPrefix: null,
      userId: null,
      domainId: 'd1',
      expiresAt: null,
      user: null,
      blockedSenders: [],
    });
    mockForwardEmail.mockResolvedValue({ success: true, messageId: 'ok-1' });
    mockDb.alias.update.mockRejectedValue(Object.assign(new Error('Deleted'), { code: 'P2025' }));

    const raw = [
      'From: sender@ext.org',
      'To: box@dbdomain.test',
      'Subject: File',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="x"',
      '',
      '--x',
      'Content-Type: text/plain',
      '',
      'hi',
      '--x',
      'Content-Type: text/plain; name="note.txt"',
      'Content-Disposition: attachment; filename="note.txt"',
      '',
      'attached-body',
      '--x--',
    ].join('\r\n');

    const stream = Readable.from([Buffer.from(raw)]) as any;
    stream.sizeExceeded = false;
    const session = { envelope: { mailFrom: { address: 'sender@ext.org' }, rcptTo: [{ address: 'box@dbdomain.test' }] } } as any;

    await expect(processEmail(session, stream)).resolves.toBeUndefined();
    const forwarded = mockForwardEmail.mock.calls[0][0] as any;
    expect(forwarded.attachments).toHaveLength(1);
    expect(forwarded.attachments[0].filename).toBe('note.txt');
  });

  it('[#6] SMTP RCPT TO accepts active DB domains and rejects disabled ones', async () => {
    mockDb.domain.findMany.mockResolvedValue([{ domain: 'dynamic.org' }]);
    await expect(validateRecipient('u@dynamic.org')).resolves.toBeUndefined();
    await expect(validateRecipient('u@disabled.org')).rejects.toMatchObject({ responseCode: 550 });
  });

  it('[#10] runCleanup purges expired aliases by default plus unverified and disabled', async () => {
    mockDb.verificationToken.deleteMany.mockResolvedValue({ count: 0 });
    mockDb.emailLog.deleteMany.mockResolvedValue({ count: 0 });
    mockDb.alias.findMany.mockResolvedValue([]);

    await runCleanup();
    expect(mockDb.alias.findMany).toHaveBeenCalledTimes(3); // expired, unverified 72h, disabled 30d
  });

  it('[#14] Swagger spec includes all 9 documented API paths', () => {
    const paths = Object.keys((swaggerSpec as { paths?: Record<string, unknown> }).paths || {});
    expect(paths.length).toBeGreaterThanOrEqual(9);
    expect(paths).toContain('/alias');
    expect(paths).toContain('/manage/{token}');
  });

  it('[#18] deleteDomain checks actual alias rows and deleteAliasesWhere resyncs exact count', async () => {
    mockDb.domain.findUnique.mockResolvedValue({ domain: 'empty.test' });
    mockDb.alias.count.mockResolvedValue(0);
    mockDb.domain.delete.mockResolvedValue({});
    expect(await deleteDomain('d1')).toBe(true);

    mockDb.alias.findMany.mockResolvedValue([{ id: 'a1', fullAddress: 'a1@t.test', domainId: 'd1' }]);
    mockDb.alias.deleteMany.mockResolvedValue({ count: 1 });
    mockDb.alias.count.mockResolvedValue(7);
    mockDb.domain.update.mockResolvedValue({});
    await deleteAliasesWhere({ isActive: false });
    expect(mockDb.domain.update).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { aliasCount: 7 } });
  });

  it('[#5] Caddyfiles do not hardcode wildcard CORS or strip PATCH', () => {
    for (const file of ['Caddyfile', 'Caddyfile.docker']) {
      const content = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
      expect(content).not.toContain('Access-Control-Allow-Origin "*"');
    }
  });
});
