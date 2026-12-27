/**
 * Public routes integration tests: verify management rate limiting falls back
 * gracefully when Redis is disconnected instead of returning HTTP 500.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

const mockGetRedisClient = jest.fn();

jest.mock('../../../services/redis', () => ({
  getRedisClient: () => mockGetRedisClient(),
  checkRateLimit: jest.fn(async () => ({ allowed: true, remaining: 5, resetAt: new Date() })),
  invalidateAliasCache: jest.fn(),
  invalidateDomainsCache: jest.fn(),
  getCachedDomains: jest.fn(async () => null),
  cacheDomains: jest.fn(),
}));

jest.mock('../../../services/database', () => ({
  __esModule: true,
  default: {
    alias: { findUnique: jest.fn() },
    domain: { findMany: jest.fn(async () => []) },
  },
}));

import prisma from '../../../services/database';

describe('publicRoutes when Redis is down', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('falls back to in-memory limiter instead of 500 when Redis client is not ready', async () => {
    mockGetRedisClient.mockReturnValue({
      status: 'reconnecting',
      call: jest.fn(() => Promise.reject(new Error('Redis connection is closed'))),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (prisma.alias.findUnique as any).mockResolvedValue(null);

    let app!: express.Express;
    await jest.isolateModulesAsync(async () => {
      const { default: publicRoutes } = await import('../../../routes/publicRoutes');
      const { globalErrorHandler } = await import('../../../middleware/errorHandler');
      app = express();
      app.use(express.json());
      app.use('/api/v1', publicRoutes);
      app.use(globalErrorHandler);
    });

    const res = await request(app).get('/api/v1/manage/some-token');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });

  it('enforces in-memory rate limit on POST /api/v1/alias when Redis is down', async () => {
    const prevLimit = process.env.ALIAS_CREATION_LIMIT_PER_IP_PER_HOUR;
    process.env.ALIAS_CREATION_LIMIT_PER_IP_PER_HOUR = '2';
    mockGetRedisClient.mockReturnValue(null);

    try {
      let app!: express.Express;
      await jest.isolateModulesAsync(async () => {
        const { default: publicRoutes } = await import('../../../routes/publicRoutes');
        const { globalErrorHandler } = await import('../../../middleware/errorHandler');
        app = express();
        app.use(express.json());
        app.use('/api/v1', publicRoutes);
        app.use(globalErrorHandler);
      });

      const r1 = await request(app).post('/api/v1/alias').send({});
      const r2 = await request(app).post('/api/v1/alias').send({});
      const r3 = await request(app).post('/api/v1/alias').send({});

      expect(r1.status).not.toBe(429);
      expect(r2.status).not.toBe(429);
      expect(r3.status).toBe(429);
      expect(r3.body.success).toBe(false);
    } finally {
      if (prevLimit === undefined) {
        delete process.env.ALIAS_CREATION_LIMIT_PER_IP_PER_HOUR;
      } else {
        process.env.ALIAS_CREATION_LIMIT_PER_IP_PER_HOUR = prevLimit;
      }
    }
  });
});
