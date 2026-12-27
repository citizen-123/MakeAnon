/**
 * Smoke test suite: fast, self-contained sanity check against src/app.ts
 * with mocked DB and Redis. Suitable for CI and pre-deploy gates.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import request from 'supertest';

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockDb: any = {
  $queryRaw: jest.fn(),
  alias: {
    count: jest.fn(),
    aggregate: jest.fn(),
  },
  domain: {
    count: jest.fn(),
    findMany: jest.fn(),
  },
};

jest.mock('../../services/database', () => ({ __esModule: true, default: mockDb }));
jest.mock('../../services/redis', () => ({
  getRedisClient: jest.fn(() => ({ status: 'close', call: jest.fn() })),
  isRedisConnected: jest.fn(() => true),
  connectRedis: jest.fn(async () => true),
  disconnectRedis: jest.fn(async () => undefined),
  checkRateLimit: jest.fn(async () => ({ allowed: true, remaining: 5, resetAt: new Date() })),
  getCachedDomains: jest.fn(async () => null),
  cacheDomains: jest.fn(async () => undefined),
  invalidateDomainsCache: jest.fn(async () => undefined),
  getCachedStats: jest.fn(async () => null),
  cacheStats: jest.fn(async () => undefined),
  getCachedAlias: jest.fn(async () => null),
  cacheAlias: jest.fn(async () => undefined),
  invalidateAliasCache: jest.fn(async () => undefined),
  cacheGet: jest.fn(async () => null),
  cacheSet: jest.fn(async () => true),
  cacheDelete: jest.fn(async () => true),
  isDeliveryRecorded: jest.fn(async () => false),
  recordDelivery: jest.fn(async () => true),
}));
jest.mock('../../utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import app from '../../app';

describe('App Smoke Suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDb.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mockDb.domain.findMany.mockResolvedValue([
      {
        id: 'dom-1',
        domain: 'test.example.com',
        description: 'Primary smoke domain',
        isDefault: true,
        aliasCount: 3,
      },
    ]);
    mockDb.alias.count.mockResolvedValueOnce(10).mockResolvedValueOnce(7);
    mockDb.domain.count.mockResolvedValue(2);
    mockDb.alias.aggregate.mockResolvedValue({ _sum: { forwardCount: 42 } });
  });

  it('imports and mounts the Express app without throwing', () => {
    expect(app).toBeDefined();
    expect(typeof app.listen).toBe('function');
  });

  it('GET /api/v1/health returns 200 healthy with database and redis checks', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toMatchObject({
      success: true,
      status: 'healthy',
      checks: {
        database: true,
        redis: true,
      },
    });
    expect(typeof res.body.timestamp).toBe('string');
  });

  it('GET /api/v1/domains returns 200 with domain list', async () => {
    const res = await request(app).get('/api/v1/domains');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].domain).toBe('test.example.com');
  });

  it('GET /api/v1/stats returns 200 with numeric counters', async () => {
    const res = await request(app).get('/api/v1/stats');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual({
      totalAliases: 10,
      activeAliases: 7,
      domainsCount: 2,
      totalEmailsForwarded: 42,
    });
  });

  it('GET /api/docs.json returns 200 OpenAPI JSON', async () => {
    const res = await request(app).get('/api/docs.json');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toHaveProperty('openapi');
    expect(res.body).toHaveProperty('paths');
  });

  it('GET / serves the SPA index.html as text/html', async () => {
    const res = await request(app).get('/');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toMatch(/<!doctype html>/i);
  });

  it('GET /api/v1/does-not-exist returns 404 JSON error', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      error: 'Not found',
    });
  });

  it('POST /api/v1/auth/login with invalid JSON returns 400 JSON error', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{invalid-json');

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(typeof res.body.error).toBe('string');
  });

  it('sets critical security headers and hides x-powered-by', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
