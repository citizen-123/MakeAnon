/**
 * Integration tests for admin routes and domain controller endpoints.
 */

import { describe, it, expect, beforeAll, beforeEach, jest } from '@jest/globals';
import express, { Express } from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';

jest.mock('../../../services/database', () => {
  const db = {
    user: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), count: jest.fn() },
    alias: { findUnique: jest.fn(), findMany: jest.fn(), delete: jest.fn(), deleteMany: jest.fn(), count: jest.fn() },
    domain: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), delete: jest.fn(), count: jest.fn() },
    emailLog: { findMany: jest.fn(), deleteMany: jest.fn(), count: jest.fn() },
    verificationToken: { deleteMany: jest.fn() },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    $transaction: jest.fn(async (fn: any) => fn(db)),
  };
  return { __esModule: true, default: db };
});

jest.mock('../../../services/redis', () => ({
  invalidateAliasCache: jest.fn(async () => undefined),
  invalidateDomainsCache: jest.fn(async () => undefined),
  getCachedDomains: jest.fn(async () => null),
  cacheDomains: jest.fn(async () => undefined),
  cacheGet: jest.fn(async () => null),
  cacheSet: jest.fn(async () => true),
}));

import prisma from '../../../services/database';
import { hashEmail } from '../../../utils/encryption';

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = prisma as any;
const JWT_SECRET = process.env.JWT_SECRET as string;

function makeToken(id: string) {
  return jwt.sign({ id, tv: 0 }, JWT_SECRET, { algorithm: 'HS256' });
}

describe('Admin & Domain routes', () => {
  let app: Express;

  beforeAll(async () => {
    const { default: adminRoutes } = await import('../../../routes/adminRoutes');
    const { default: domainRoutes } = await import('../../../routes/domainRoutes');
    app = express();
    app.use(express.json());
    app.use('/api/v1/admin', adminRoutes);
    app.use('/api/v1/domains', domainRoutes);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    db.$transaction.mockImplementation(async (fn: any) => fn(db));
  });

  const mockAdminUser = (isAdmin = true) => {
    db.user.findUnique.mockResolvedValue({
      id: 'u-1',
      email: 'admin@example.com',
      isEmailEncrypted: false,
      isActive: true,
      isAdmin,
      tokenVersion: 0,
    });
  };

  it('rejects non-admin users on /admin/* with 403', async () => {
    mockAdminUser(false);
    const res = await request(app)
      .get('/api/v1/admin/stats')
      .set('Authorization', `Bearer ${makeToken('u-1')}`);
    expect(res.status).toBe(403);
  });

  it('prevents an admin from removing their own admin privileges', async () => {
    mockAdminUser(true);
    const res = await request(app)
      .put('/api/v1/admin/users/u-1')
      .set('Authorization', `Bearer ${makeToken('u-1')}`)
      .send({ isAdmin: false });
    expect(res.status).toBe(400);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('searches users by exact email HMAC when query contains @', async () => {
    mockAdminUser(true);
    db.user.findMany.mockResolvedValue([]);
    db.user.count.mockResolvedValue(0);

    const res = await request(app)
      .get('/api/v1/admin/users?search=john.doe@gmail.com')
      .set('Authorization', `Bearer ${makeToken('u-1')}`);

    expect(res.status).toBe(200);
    expect(db.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { emailHash: hashEmail('john.doe@gmail.com') },
      })
    );
  });

  it('validates the active query param on GET /admin/aliases', async () => {
    mockAdminUser(true);
    db.alias.findMany.mockResolvedValue([]);
    db.alias.count.mockResolvedValue(0);

    for (const query of ['active=yes', 'active=', 'active=true&active=false']) {
      const res = await request(app)
        .get(`/api/v1/admin/aliases?${query}`)
        .set('Authorization', `Bearer ${makeToken('u-1')}`);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, error: 'active must be true or false' });
    }
    expect(db.alias.findMany).not.toHaveBeenCalled();

    const okTrue = await request(app)
      .get('/api/v1/admin/aliases?active=true')
      .set('Authorization', `Bearer ${makeToken('u-1')}`);
    expect(okTrue.status).toBe(200);
    expect(db.alias.findMany.mock.calls[0][0].where.isActive).toBe(true);

    const okFalse = await request(app)
      .get('/api/v1/admin/aliases?active=false')
      .set('Authorization', `Bearer ${makeToken('u-1')}`);
    expect(okFalse.status).toBe(200);
    expect(db.alias.findMany.mock.calls[1][0].where.isActive).toBe(false);
  });

  it('returns 404 when admin deletes an alias concurrently removed (P2025)', async () => {
    mockAdminUser(true);
    db.alias.findUnique.mockResolvedValue({ id: 'a-1', fullAddress: 'x@test.com', domainId: 'd-1' });
    db.alias.delete.mockRejectedValue(Object.assign(new Error('Not found'), { code: 'P2025' }));

    const res = await request(app)
      .delete('/api/v1/admin/aliases/a-1')
      .set('Authorization', `Bearer ${makeToken('u-1')}`);
    expect(res.status).toBe(404);
  });

  it('POST /admin/cleanup runs all 5 cleanup sweeps including unverified and disabled aliases', async () => {
    mockAdminUser(true);
    db.verificationToken.deleteMany.mockResolvedValue({ count: 2 });
    db.alias.findMany.mockResolvedValue([]);
    db.emailLog.deleteMany.mockResolvedValue({ count: 5 });

    const res = await request(app)
      .post('/api/v1/admin/cleanup')
      .set('Authorization', `Bearer ${makeToken('u-1')}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      expiredTokens: 2,
      expiredAliases: 0,
      unverifiedAliases: 0,
      disabledAliases: 0,
      oldLogs: 5,
    });
  });

  it('allows public GET /domains and blocks non-admin POST /domains', async () => {
    db.domain.findMany.mockResolvedValue([{ id: 'd-1', domain: 'makeanon.info', description: null, isDefault: true, aliasCount: 0 }]);
    const pub = await request(app).get('/api/v1/domains');
    expect(pub.status).toBe(200);
    expect(pub.body.data).toHaveLength(1);

    mockAdminUser(false);
    const forbidden = await request(app)
      .post('/api/v1/domains')
      .set('Authorization', `Bearer ${makeToken('u-1')}`)
      .send({ domain: 'new.example.com' });
    expect(forbidden.status).toBe(403);
  });

  it('lets an admin create a domain via POST /domains', async () => {
    mockAdminUser(true);
    db.domain.create.mockResolvedValue({
      id: 'd-2',
      domain: 'new.example.com',
      description: null,
      isDefault: false,
      aliasCount: 0,
    });

    const res = await request(app)
      .post('/api/v1/domains')
      .set('Authorization', `Bearer ${makeToken('u-1')}`)
      .send({ domain: 'new.example.com' });
    expect(res.status).toBe(201);
    expect(res.body.data.domain).toBe('new.example.com');
  });
});
