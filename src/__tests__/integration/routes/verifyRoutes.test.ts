/**
 * Integration tests for /api/v1/verify/:token, /api/v1/verify/resend,
 * and /api/v1/management-link routes.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import type { Express } from 'express';
import request from 'supertest';
import { hashEmail } from '../../../utils/encryption';

const mockVerificationFindUnique = jest.fn<(args: unknown) => Promise<unknown>>();
const mockVerificationFindFirst = jest.fn<(args: unknown) => Promise<unknown>>();
const mockVerificationCreate = jest.fn<(args: unknown) => Promise<unknown>>();
const mockVerificationUpdateMany = jest.fn<(args: unknown) => Promise<{ count: number }>>();

const mockAliasFindUnique = jest.fn<(args: unknown) => Promise<unknown>>();
const mockAliasFindFirst = jest.fn<(args: unknown) => Promise<unknown>>();
const mockAliasUpdate = jest.fn<(args: unknown) => Promise<unknown>>();

const mockInvalidateAliasCache = jest.fn<(addr: string) => Promise<void>>();
const mockSendNotification = jest.fn<
  (to: string, subject: string, text: string, html?: string) => Promise<{ success: boolean }>
>();

jest.mock('../../../services/database', () => ({
  __esModule: true,
  default: {
    verificationToken: {
      findUnique: (args: unknown) => mockVerificationFindUnique(args),
      findFirst: (args: unknown) => mockVerificationFindFirst(args),
      create: (args: unknown) => mockVerificationCreate(args),
      deleteMany: (args: unknown) => mockVerificationUpdateMany(args),
    },
    alias: {
      findUnique: (args: unknown) => mockAliasFindUnique(args),
      findFirst: (args: unknown) => mockAliasFindFirst(args),
      update: (args: unknown) => mockAliasUpdate(args),
    },
    domain: {
      findMany: jest.fn(async () => []),
    },
  },
}));

jest.mock('../../../services/redis', () => ({
  getRedisClient: jest.fn(() => null),
  isRedisConnected: jest.fn(() => false),
  checkRateLimit: jest.fn(async () => ({ allowed: true, remaining: 5, resetAt: new Date() })),
  invalidateAliasCache: (addr: string) => mockInvalidateAliasCache(addr),
  invalidateDomainsCache: jest.fn(),
  getCachedAlias: jest.fn(async () => null),
  cacheAlias: jest.fn(),
  getCachedDomains: jest.fn(async () => null),
  cacheDomains: jest.fn(),
  getCachedStats: jest.fn(async () => null),
  cacheStats: jest.fn(),
}));

jest.mock('../../../services/emailService', () => ({
  sendNotification: (to: string, subject: string, text: string, html?: string) =>
    mockSendNotification(to, subject, text, html),
}));

import app from '../../../app';

const DEST_EMAIL = 'user@example.com';
const DEST_HASH = hashEmail(DEST_EMAIL);
const ALIAS_ID = 'alias-123';
const ALIAS_ADDRESS = 'anon@test.example.com';
const MGMT_TOKEN = 'mgmt-token-abc';

const makeAlias = (overrides: Record<string, unknown> = {}) => ({
  id: ALIAS_ID,
  fullAddress: ALIAS_ADDRESS,
  destinationEmail: DEST_EMAIL,
  destinationHash: DEST_HASH,
  destinationIv: null,
  destinationSalt: null,
  destinationAuthTag: null,
  isEncrypted: false,
  managementToken: MGMT_TOKEN,
  emailVerified: false,
  isActive: false,
  isPrivate: false,
  ...overrides,
});

const makeTokenRecord = (overrides: Record<string, unknown> = {}) => ({
  id: 'tok-1',
  token: 'valid-token',
  email: DEST_HASH,
  type: 'alias_verify',
  metadata: JSON.stringify({ aliasId: ALIAS_ID }),
  expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  usedAt: null,
  createdAt: new Date(Date.now() - 5 * 60 * 1000),
  ...overrides,
});

describe('GET /api/v1/verify/:token', () => {
  const originalBaseUrl = process.env.BASE_URL;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.BASE_URL = 'https://test.example.com';
    mockSendNotification.mockResolvedValue({ success: true });
    mockInvalidateAliasCache.mockResolvedValue(undefined);
    mockAliasUpdate.mockResolvedValue(makeAlias({ emailVerified: true, isActive: true }));
    mockVerificationUpdateMany.mockResolvedValue({ count: 1 });
  });

  afterEach(() => {
    if (originalBaseUrl === undefined) delete process.env.BASE_URL;
    else process.env.BASE_URL = originalBaseUrl;
  });

  it('returns 400 for an invalid token', async () => {
    mockVerificationFindUnique.mockResolvedValue(null);

    const res = await request(app).get('/api/v1/verify/does-not-exist');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, error: 'Invalid verification token' });
  });

  it('returns 400 for an expired token', async () => {
    mockVerificationFindUnique.mockResolvedValue(
      makeTokenRecord({ expiresAt: new Date(Date.now() - 60_000) })
    );

    const res = await request(app).get('/api/v1/verify/expired-token');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, error: 'This verification link has expired' });
    expect(mockAliasUpdate).not.toHaveBeenCalled();
  });

  it('returns 400 for an already used token', async () => {
    mockVerificationFindUnique.mockResolvedValue(
      makeTokenRecord({ usedAt: new Date(Date.now() - 60_000) })
    );

    const res = await request(app).get('/api/v1/verify/used-token');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      success: false,
      error: 'This verification link has already been used',
    });
    expect(mockAliasUpdate).not.toHaveBeenCalled();
  });

  it('activates alias, sends management link, and redirects when BASE_URL is set', async () => {
    mockVerificationFindUnique.mockResolvedValue(makeTokenRecord());
    mockAliasFindUnique.mockResolvedValue(makeAlias());

    const res = await request(app).get('/api/v1/verify/valid-token');

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(
      `https://test.example.com/#manage?token=${encodeURIComponent(MGMT_TOKEN)}&verified=true`
    );
    expect(mockAliasUpdate).toHaveBeenCalledWith({
      where: { id: ALIAS_ID },
      data: { emailVerified: true, isActive: true, disabledAt: null },
    });
    expect(mockInvalidateAliasCache).toHaveBeenCalledWith(ALIAS_ADDRESS);
    expect(mockSendNotification).toHaveBeenCalledTimes(1);
    expect(mockSendNotification.mock.calls[0][0]).toBe(DEST_EMAIL);
  });

  it('returns JSON with alias and managementUrl when BASE_URL is unset', async () => {
    delete process.env.BASE_URL;
    mockVerificationFindUnique.mockResolvedValue(makeTokenRecord());
    mockAliasFindUnique.mockResolvedValue(makeAlias());

    const res = await request(app).get('/api/v1/verify/valid-token');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.alias).toBe(ALIAS_ADDRESS);
    expect(res.body.data.managementUrl).toContain(MGMT_TOKEN);
    expect(mockSendNotification).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/v1/verify/resend', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSendNotification.mockResolvedValue({ success: true });
    mockVerificationFindFirst.mockResolvedValue(null);
    mockVerificationCreate.mockResolvedValue({});
  });

  it('returns 400 when neither aliasId nor email is provided', async () => {
    const res = await request(app).post('/api/v1/verify/resend').send({});
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('returns 400 for an invalid email format', async () => {
    const res = await request(app).post('/api/v1/verify/resend').send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('returns the same 200 message whether or not a matching unverified alias exists', async () => {
    mockAliasFindFirst.mockResolvedValueOnce(makeAlias()).mockResolvedValueOnce(null);

    const foundRes = await request(app)
      .post('/api/v1/verify/resend')
      .send({ aliasId: ALIAS_ID });
    const missingRes = await request(app)
      .post('/api/v1/verify/resend')
      .send({ aliasId: 'missing-id' });

    expect(foundRes.status).toBe(200);
    expect(missingRes.status).toBe(200);
    expect(foundRes.body).toEqual(missingRes.body);
    expect(foundRes.body.success).toBe(true);
    expect(mockSendNotification).toHaveBeenCalledTimes(1);
    expect(mockSendNotification.mock.calls[0][0]).toBe(DEST_EMAIL);
  });
});

describe('POST /api/v1/management-link', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSendNotification.mockResolvedValue({ success: true });
  });

  it('returns 400 when aliasAddress or destinationEmail is missing/invalid', async () => {
    const res = await request(app)
      .post('/api/v1/management-link')
      .send({ aliasAddress: ALIAS_ADDRESS, destinationEmail: 'bad' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('sends email for existing public alias and returns identical 200 body for nonexistent alias', async () => {
    mockAliasFindFirst.mockResolvedValueOnce(makeAlias()).mockResolvedValueOnce(null);

    const foundRes = await request(app)
      .post('/api/v1/management-link')
      .send({ aliasAddress: ALIAS_ADDRESS, destinationEmail: DEST_EMAIL });
    const missingRes = await request(app)
      .post('/api/v1/management-link')
      .send({ aliasAddress: 'nope@test.example.com', destinationEmail: 'other@example.com' });

    expect(foundRes.status).toBe(200);
    expect(missingRes.status).toBe(200);
    expect(foundRes.body).toEqual(missingRes.body);
    expect(foundRes.body.success).toBe(true);
    expect(mockSendNotification).toHaveBeenCalledTimes(1);
    expect(mockSendNotification.mock.calls[0][0]).toBe(DEST_EMAIL);
  });

  it('enforces management rate limit (20 requests per window -> 429 on 21st)', async () => {
    mockAliasFindFirst.mockResolvedValue(null);

    let isolatedApp!: Express;
    await jest.isolateModulesAsync(async () => {
      isolatedApp = (await import('../../../app')).default;
    });

    for (let i = 0; i < 20; i++) {
      const res = await request(isolatedApp)
        .post('/api/v1/management-link')
        .send({ aliasAddress: ALIAS_ADDRESS, destinationEmail: DEST_EMAIL });
      expect(res.status).toBe(200);
    }

    const limitedRes = await request(isolatedApp)
      .post('/api/v1/management-link')
      .send({ aliasAddress: ALIAS_ADDRESS, destinationEmail: DEST_EMAIL });

    expect(limitedRes.status).toBe(429);
    expect(limitedRes.body.success).toBe(false);
  });
});
