/**
 * API contract tests against the Express app and OpenAPI 3.0 specification.
 */

import { describe, it, expect, beforeAll, beforeEach, jest } from '@jest/globals';
import type { Express } from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockDb: any = {
  $queryRaw: jest.fn(async () => [1]),
  $transaction: jest.fn(async (fn: any) => fn(mockDb)),
  user: { findUnique: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  alias: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    count: jest.fn(),
    aggregate: jest.fn(),
  },
  domain: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), count: jest.fn() },
  emailLog: { findMany: jest.fn(), count: jest.fn() },
  blockedSender: { findFirst: jest.fn(), create: jest.fn(), delete: jest.fn() },
};

const mockRedisConnected = jest.fn(() => true);

jest.mock('../../services/database', () => ({ __esModule: true, default: mockDb }));
jest.mock('../../services/redis', () => ({
  getRedisClient: jest.fn(() => null),
  isRedisConnected: () => mockRedisConnected(),
  checkRateLimit: jest.fn(async () => ({ allowed: true, remaining: 50, resetAt: new Date(Date.now() + 60000) })),
  invalidateAliasCache: jest.fn(async () => undefined),
  invalidateDomainsCache: jest.fn(async () => undefined),
  getCachedDomains: jest.fn(async () => null),
  cacheDomains: jest.fn(async () => undefined),
  getCachedStats: jest.fn(async () => null),
  cacheStats: jest.fn(async () => undefined),
  cacheGet: jest.fn(async () => null),
  cacheSet: jest.fn(async () => undefined),
}));
jest.mock('../../services/verificationService', () => ({
  sendAliasVerificationEmail: jest.fn(async () => true),
  sendManagementLinkEmail: jest.fn(async () => true),
  verifyToken: jest.fn(async () => ({ success: false, error: 'Invalid or expired verification token' })),
}));

import { encryptEmail } from '../../utils/encryption';

const JWT_SECRET = process.env.JWT_SECRET as string;
const FORBIDDEN_FIELDS = [
  'destinationIv',
  'destinationSalt',
  'destinationAuthTag',
  'destinationHash',
  'isEncrypted',
  'password',
];

function expectErrorEnvelope(res: request.Response, status: number): void {
  expect(res.status).toBe(status);
  expect(res.body).toEqual(expect.objectContaining({
    success: false,
    error: expect.any(String),
  }));
  expect(res.body.error.length).toBeGreaterThan(0);
  expect(res.body.stack).toBeUndefined();
  expect(JSON.stringify(res.body)).not.toMatch(/\n\s+at\s+/);
}

function expectNoForbiddenFields(obj: Record<string, unknown>): void {
  for (const field of FORBIDDEN_FIELDS) {
    expect(obj).not.toHaveProperty(field);
  }
}

describe('API Contract Tests', () => {
  let app: Express;

  beforeAll(async () => {
    process.env.CORS_ORIGIN = 'https://makeanon.info';
    app = (await import('../../app')).default;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockRedisConnected.mockReturnValue(true);
    mockDb.$queryRaw.mockResolvedValue([1]);
    mockDb.$transaction.mockImplementation(async (fn: any) => fn(mockDb));
    mockDb.domain.findMany.mockResolvedValue([
      {
        id: '11111111-1111-4111-8111-111111111111',
        domain: 'makeanon.info',
        description: 'Primary domain',
        isDefault: true,
        aliasCount: 42,
      },
    ]);
    mockDb.alias.count.mockResolvedValue(10);
    mockDb.domain.count.mockResolvedValue(1);
    mockDb.alias.aggregate.mockResolvedValue({ _sum: { forwardCount: 25 } });
  });

  describe('OpenAPI 3.0 specification', () => {
    it('serves a valid OpenAPI 3.0.x spec at /api/docs.json', async () => {
      const res = await request(app).get('/api/docs.json');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/application\/json/);
      expect(res.body.openapi).toMatch(/^3\.0\.\d+$/);
      expect(res.body.info).toEqual(expect.objectContaining({
        title: expect.any(String),
        version: expect.any(String),
      }));
      expect(res.body.paths).toBeDefined();
      expect(typeof res.body.paths).toBe('object');
      expect(res.body.components?.schemas).toEqual(expect.objectContaining({
        Error: expect.objectContaining({ type: 'object' }),
        Alias: expect.objectContaining({ type: 'object' }),
        Domain: expect.objectContaining({ type: 'object' }),
      }));
    });
  });

  describe('Documented paths exist and use consistent JSON envelope', () => {
    const coreOperations: Array<{
      specPath: string;
      method: 'get' | 'post' | 'put' | 'delete';
      url: string;
      body?: Record<string, unknown>;
    }> = [
      { specPath: '/health', method: 'get', url: '/api/v1/health' },
      { specPath: '/stats', method: 'get', url: '/api/v1/stats' },
      { specPath: '/domains', method: 'get', url: '/api/v1/domains' },
      { specPath: '/alias', method: 'post', url: '/api/v1/alias', body: {} },
      { specPath: '/verify/{token}', method: 'get', url: '/api/v1/verify/nonexistent-token' },
      { specPath: '/verify/resend', method: 'post', url: '/api/v1/verify/resend', body: {} },
      { specPath: '/manage/{token}', method: 'get', url: '/api/v1/manage/nonexistent-token' },
      { specPath: '/manage/{token}', method: 'put', url: '/api/v1/manage/nonexistent-token', body: {} },
      { specPath: '/manage/{token}', method: 'delete', url: '/api/v1/manage/nonexistent-token' },
      { specPath: '/manage/{token}/block', method: 'post', url: '/api/v1/manage/nonexistent-token/block', body: { email: 'spam@example.com' } },
      { specPath: '/manage/{token}/block/{senderId}', method: 'delete', url: '/api/v1/manage/nonexistent-token/block/sender-1' },
    ];

    it('matches every core documented path/method on the Express app', async () => {
      const specRes = await request(app).get('/api/docs.json');
      const specPaths = specRes.body.paths as Record<string, Record<string, { responses: Record<string, unknown> }>>;

      mockDb.alias.findUnique.mockResolvedValue(null);
      mockDb.alias.findFirst.mockResolvedValue(null);

      for (const op of coreOperations) {
        expect(specPaths[op.specPath]?.[op.method]).toBeDefined();

        const req = request(app)[op.method](op.url);
        const res = op.body ? await req.send(op.body) : await req;

        expect(typeof res.body.success).toBe('boolean');
        if (res.body.success) {
          if (op.specPath !== '/health') {
            expect(res.body).toHaveProperty('data');
          }
        } else {
          expect(typeof res.body.error).toBe('string');
          // Ensure route actually matched instead of falling through to notFoundHandler
          expect(res.body.error).not.toBe('Not found');
        }

        const documentedStatuses = Object.keys(specPaths[op.specPath][op.method].responses).map(Number);
        if (!documentedStatuses.includes(res.status)) {
          // Verify non-2xx responses still adhere to the error envelope contract
          expect(res.status).toBeGreaterThanOrEqual(400);
          expect(res.body.success).toBe(false);
        }
      }
    });
  });

  describe('Error contract', () => {
    it('returns 400 error envelope for malformed JSON', async () => {
      const res = await request(app)
        .post('/api/v1/alias')
        .set('Content-Type', 'application/json')
        .send('{malformed');

      expectErrorEnvelope(res, 400);
    });

    it('returns 400 error envelope for invalid input', async () => {
      const aliasRes = await request(app)
        .post('/api/v1/alias')
        .send({ destinationEmail: 'not-an-email' });
      expectErrorEnvelope(aliasRes, 400);

      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'bad' });
      expectErrorEnvelope(loginRes, 400);
    });

    it('returns 401 error envelope for missing or invalid Bearer token', async () => {
      const missing = await request(app).get('/api/v1/auth/profile');
      expectErrorEnvelope(missing, 401);

      const invalid = await request(app)
        .get('/api/v1/aliases')
        .set('Authorization', 'Bearer invalid.jwt.token');
      expectErrorEnvelope(invalid, 401);
    });

    it('returns 403 error envelope for non-admin on admin route', async () => {
      const userToken = jwt.sign({ id: 'user-1', tv: 0 }, JWT_SECRET, { algorithm: 'HS256' });
      mockDb.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'user@example.com',
        isEmailEncrypted: false,
        isActive: true,
        isAdmin: false,
        tokenVersion: 0,
      });

      const res = await request(app)
        .get('/api/v1/admin/users')
        .set('Authorization', `Bearer ${userToken}`);
      expectErrorEnvelope(res, 403);
    });

    it('returns 404 error envelope for unknown /api/v1/* route without path reflection', async () => {
      const secretSegment = 'contract-missing-route-xyz123';
      const res = await request(app).get(`/api/v1/${secretSegment}`);

      expectErrorEnvelope(res, 404);
      expect(res.body.error).not.toContain(secretSegment);
    });

    it('returns 413 error envelope for request body larger than 100kb', async () => {
      const res = await request(app)
        .post('/api/v1/alias')
        .send({ destinationEmail: 'user@example.com', description: 'x'.repeat(120 * 1024) });

      expectErrorEnvelope(res, 413);
    });
  });

  describe('Security & CORS header contract', () => {
    it('sets helmet headers and suppresses x-powered-by', async () => {
      const res = await request(app).get('/api/v1/health');

      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBeDefined();
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('enforces configured CORS origin and allows standard headers/methods', async () => {
      const allowed = await request(app)
        .options('/api/v1/domains')
        .set('Origin', 'https://makeanon.info')
        .set('Access-Control-Request-Method', 'PUT');
      expect(allowed.headers['access-control-allow-origin']).toBe('https://makeanon.info');
      expect(allowed.headers['access-control-allow-methods']).toContain('PUT');

      const disallowed = await request(app)
        .get('/api/v1/health')
        .set('Origin', 'https://untrusted.example');
      expect(disallowed.headers['access-control-allow-origin']).not.toBe('https://untrusted.example');
    });
  });

  describe('Public response shapes & field redaction', () => {
    it('matches /health shape for healthy, degraded, and unhealthy states', async () => {
      const healthy = await request(app).get('/api/v1/health');
      expect(healthy.status).toBe(200);
      expect(healthy.body).toEqual(expect.objectContaining({
        success: true,
        status: 'healthy',
        checks: { database: true, redis: true },
        timestamp: expect.any(String),
      }));

      mockRedisConnected.mockReturnValue(false);
      const degraded = await request(app).get('/api/v1/health');
      expect(degraded.status).toBe(200);
      expect(degraded.body.status).toBe('degraded');
      expect(degraded.body.checks).toEqual({ database: true, redis: false });

      mockDb.$queryRaw.mockRejectedValue(new Error('db down'));
      const unhealthy = await request(app).get('/api/v1/health');
      expect(unhealthy.status).toBe(503);
      expect(unhealthy.body.success).toBe(false);
      expect(unhealthy.body.status).toBe('unhealthy');
      expect(unhealthy.body.checks.database).toBe(false);
    });

    it('matches /stats response shape', async () => {
      const res = await request(app).get('/api/v1/stats');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        data: expect.objectContaining({
          totalAliases: expect.any(Number),
          activeAliases: expect.any(Number),
          domainsCount: expect.any(Number),
        }),
      });
    });

    it('matches /domains response shape without leaking sensitive fields', async () => {
      const res = await request(app).get('/api/v1/domains');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data[0]).toEqual(expect.objectContaining({
        id: expect.any(String),
        domain: expect.any(String),
      }));
      expectNoForbiddenFields(res.body.data[0]);
    });

    it('matches /manage/:token alias shape and strips encryption/password fields', async () => {
      const aliasId = '22222222-2222-4222-8222-222222222222';
      const encrypted = encryptEmail('real@example.com', aliasId);
      const now = new Date('2026-01-01T00:00:00.000Z');

      mockDb.alias.findUnique.mockResolvedValue({
        id: aliasId,
        alias: 'abc123',
        fullAddress: 'abc123@makeanon.info',
        destinationEmail: encrypted.ciphertext,
        destinationIv: encrypted.iv,
        destinationSalt: encrypted.salt,
        destinationAuthTag: encrypted.authTag,
        destinationHash: 'hashed-email',
        isEncrypted: true,
        label: 'Shopping',
        description: 'Store signups',
        isActive: true,
        emailVerified: true,
        replyEnabled: true,
        forwardCount: 3,
        blockedCount: 1,
        disabledAt: null,
        createdAt: now,
        domain: { id: '11111111-1111-4111-8111-111111111111', domain: 'makeanon.info' },
        emailLogs: [],
        blockedSenders: [],
      });

      const res = await request(app).get('/api/v1/manage/valid-mgmt-token');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toEqual(expect.objectContaining({
        id: aliasId,
        alias: 'abc123',
        fullAddress: 'abc123@makeanon.info',
        destinationEmail: 'real@example.com',
        label: 'Shopping',
        description: 'Store signups',
        isActive: true,
        emailVerified: true,
        replyEnabled: true,
        forwardCount: 3,
        blockedCount: 1,
        createdAt: now.toISOString(),
      }));
      expectNoForbiddenFields(res.body.data);
    });

    it('matches POST /alias 201 response shape and never leaks encryption/password fields', async () => {
      const domain = {
        id: '11111111-1111-4111-8111-111111111111',
        domain: 'makeanon.info',
        isActive: true,
        isPublic: true,
        isDefault: true,
      };
      const now = new Date('2026-01-01T00:00:00.000Z');
      mockDb.domain.findFirst = jest.fn(async () => domain);
      mockDb.domain.findUnique.mockResolvedValue(domain);
      mockDb.alias.count.mockResolvedValue(0);
      mockDb.alias.findUnique.mockResolvedValue(null);
      mockDb.alias.create.mockResolvedValue({
        id: '33333333-3333-4333-8333-333333333333',
        alias: 'myalias1',
        fullAddress: 'myalias1@makeanon.info',
        domain: { id: domain.id, domain: domain.domain },
        emailVerified: false,
        isActive: true,
        label: 'Test',
        replyEnabled: true,
        createdAt: now,
        expiresAt: null,
      });

      const res = await request(app)
        .post('/api/v1/alias')
        .send({ destinationEmail: 'user@example.com', customAlias: 'myalias1', label: 'Test' });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toEqual(expect.objectContaining({
        id: expect.any(String),
        alias: 'myalias1',
        fullAddress: 'myalias1@makeanon.info',
        destinationEmail: 'user@example.com',
        emailVerified: false,
        isActive: true,
        replyEnabled: true,
        managementToken: expect.any(String),
        createdAt: now.toISOString(),
      }));
      expectNoForbiddenFields(res.body.data);
    });
  });
});
