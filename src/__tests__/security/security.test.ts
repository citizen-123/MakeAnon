/**
 * Real security test suite against Express routes, auth middleware,
 * encryption utilities, and SMTP sender-blocking.
 */

import { describe, it, expect, beforeAll, beforeEach, jest } from '@jest/globals';
import type { Express } from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockDb: any = {
  $queryRaw: jest.fn(async () => [1]),
  $transaction: jest.fn(async (fn: any) => fn(mockDb)),
  user: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), count: jest.fn() },
  alias: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), count: jest.fn() },
  domain: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), count: jest.fn() },
  emailLog: { findMany: jest.fn(), count: jest.fn() },
};

jest.mock('../../services/database', () => ({ __esModule: true, default: mockDb }));
jest.mock('../../services/redis', () => ({
  getRedisClient: jest.fn(() => null),
  isRedisConnected: jest.fn(() => false),
  checkRateLimit: jest.fn(async () => ({ allowed: true, remaining: 50, resetAt: new Date(Date.now() + 60000) })),
  invalidateAliasCache: jest.fn(async () => undefined),
  invalidateDomainsCache: jest.fn(async () => undefined),
  getCachedDomains: jest.fn(async () => null),
  cacheDomains: jest.fn(async () => undefined),
  getCachedStats: jest.fn(async () => null),
  cacheStats: jest.fn(async () => undefined),
}));

import { encryptEmail, decryptEmail, verifyEncryptionSetup } from '../../utils/encryption';
import { wildcardMatch } from '../../services/smtpServer';
import { scrubEmailAddresses } from '../../services/emailService';
import { isValidEmail, isValidCustomAlias } from '../../utils/helpers';

const JWT_SECRET = process.env.JWT_SECRET as string;

describe('Security Suite', () => {
  let app: Express;
  const savedMasterKey = process.env.MASTER_ENCRYPTION_KEY;

  beforeAll(async () => {
    process.env.CORS_ORIGIN = 'https://makeanon.info';
    app = (await import('../../app')).default;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.MASTER_ENCRYPTION_KEY = savedMasterKey;
    mockDb.$transaction.mockImplementation(async (fn: any) => fn(mockDb));
  });

  describe('Authentication & JWT hardening', () => {
    it('rejects unsigned alg=none JWTs', async () => {
      const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({ id: 'u1', tv: 0 })).toString('base64url');
      const forged = `${header}.${payload}.`;

      const res = await request(app)
        .get('/api/v1/auth/profile')
        .set('Authorization', `Bearer ${forged}`);
      expect(res.status).toBe(401);
    });

    it('rejects JWTs signed with a different secret or wrong tokenVersion', async () => {
      const wrongSecret = jwt.sign({ id: 'u1', tv: 0 }, 'wrong-secret', { algorithm: 'HS256' });
      expect(
        (await request(app).get('/api/v1/auth/profile').set('Authorization', `Bearer ${wrongSecret}`)).status
      ).toBe(401);

      const staleToken = jwt.sign({ id: 'u1', tv: 0 }, JWT_SECRET, { algorithm: 'HS256' });
      mockDb.user.findUnique.mockResolvedValue({
        id: 'u1',
        email: 'a@b.com',
        isEmailEncrypted: false,
        isActive: true,
        isAdmin: false,
        tokenVersion: 1,
      });
      expect(
        (await request(app).get('/api/v1/auth/profile').set('Authorization', `Bearer ${staleToken}`)).status
      ).toBe(401);
    });

    it('rejects non-admin access to /admin/* and admin domain endpoints', async () => {
      const userToken = jwt.sign({ id: 'u1', tv: 0 }, JWT_SECRET, { algorithm: 'HS256' });
      mockDb.user.findUnique.mockResolvedValue({
        id: 'u1',
        email: 'a@b.com',
        isEmailEncrypted: false,
        isActive: true,
        isAdmin: false,
        tokenVersion: 0,
      });

      expect((await request(app).get('/api/v1/admin/users').set('Authorization', `Bearer ${userToken}`)).status).toBe(403);
      expect(
        (await request(app).post('/api/v1/domains').set('Authorization', `Bearer ${userToken}`).send({ domain: 'evil.com' })).status
      ).toBe(403);
    });
  });

  describe('Input validation & injection defense', () => {
    it('rejects CRLF / SMTP header-injection characters in email addresses', () => {
      expect(isValidEmail('victim@example.com\r\nBcc: attacker@evil.com')).toBe(false);
      expect(isValidEmail('victim@example.com\nX-Injected: 1')).toBe(false);
      expect(isValidEmail('a@b.com,c@d.com')).toBe(false);
      expect(isValidEmail('<a@b.com>')).toBe(false);
    });

    it('blocks reserved local parts and reply-prefix custom aliases', () => {
      for (const reserved of ['admin', 'postmaster', 'abuse', 'security', 'noreply', 'ssl-admin', 'r123456']) {
        expect(isValidCustomAlias(reserved)).toBe(false);
      }
    });

    it('rejects operator-injection objects on public alias and profile routes', async () => {
      const r1 = await request(app).post('/api/v1/alias').send({ destinationEmail: { $ne: '' } });
      expect(r1.status).toBe(400);

      const token = jwt.sign({ id: 'u1', tv: 0 }, JWT_SECRET, { algorithm: 'HS256' });
      mockDb.user.findUnique.mockResolvedValue({
        id: 'u1',
        email: 'a@b.com',
        isEmailEncrypted: false,
        isActive: true,
        isAdmin: false,
        tokenVersion: 0,
      });
      const r2 = await request(app)
        .put('/api/v1/auth/profile')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: { set: 'pwn' } });
      expect(r2.status).toBe(400);
    });

    it('bounds glob matching time against ReDoS-style patterns', () => {
      const start = Date.now();
      expect(wildcardMatch('*a*a*a*a*a*a*a*@b', 'a'.repeat(500) + '@c')).toBe(false);
      expect(Date.now() - start).toBeLessThan(50);
    });
  });

  describe('Crypto & privacy guarantees', () => {
    it('rejects non-hex 64-char master keys instead of silently using an empty key', () => {
      process.env.MASTER_ENCRYPTION_KEY = 'z'.repeat(64);
      expect(verifyEncryptionSetup()).toBe(false);
    });

    it('detects GCM tampering and enforces per-alias key isolation', () => {
      const enc = encryptEmail('secret@example.com', 'alias-1');
      expect(() => decryptEmail(enc, 'alias-2')).toThrow();
      expect(() => decryptEmail({ ...enc, authTag: Buffer.alloc(16).toString('base64') }, 'alias-1')).toThrow();
    });

    it('scrubs destination email addresses from SMTP errors', () => {
      const scrubbed = scrubEmailAddresses('550 5.1.1 <real.user@private.org> User unknown');
      expect(scrubbed).not.toContain('real.user@private.org');
      expect(scrubbed).toContain('[redacted]');
    });

    it('never exposes secrets in admin alias listings', async () => {
      const adminToken = jwt.sign({ id: 'admin-1', tv: 0 }, JWT_SECRET, { algorithm: 'HS256' });
      mockDb.user.findUnique.mockResolvedValue({
        id: 'admin-1',
        email: 'admin@example.com',
        isEmailEncrypted: false,
        isActive: true,
        isAdmin: true,
        tokenVersion: 0,
      });
      mockDb.alias.findMany.mockResolvedValue([]);
      mockDb.alias.count.mockResolvedValue(0);

      const res = await request(app)
        .get('/api/v1/admin/aliases')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(res.status).toBe(200);
      const select = mockDb.alias.findMany.mock.calls[0][0].select;
      expect(select.managementToken).toBeUndefined();
      expect(select.destinationEmail).toBeUndefined();
      expect(select.destinationHash).toBeUndefined();
    });
  });

  describe('HTTP security headers & CORS', () => {
    it('sets Helmet headers and enforces CORS origin + PATCH method', async () => {
      const allowed = await request(app)
        .options('/api/v1/domains')
        .set('Origin', 'https://makeanon.info')
        .set('Access-Control-Request-Method', 'PATCH');
      expect(allowed.headers['access-control-allow-origin']).toBe('https://makeanon.info');
      expect(allowed.headers['access-control-allow-methods']).toContain('PATCH');
      expect(allowed.headers['x-content-type-options']).toBe('nosniff');

      const blocked = await request(app)
        .get('/api/v1/health')
        .set('Origin', 'https://evil.example');
      expect(blocked.headers['access-control-allow-origin']).not.toBe('https://evil.example');
      expect(blocked.headers['access-control-allow-origin']).not.toBe('*');
    });
  });
});
