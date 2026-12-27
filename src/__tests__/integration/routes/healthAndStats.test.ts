/**
 * Integration tests for /api/v1/health and /api/v1/stats routes.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import request from 'supertest';

const mockQueryRaw = jest.fn<() => Promise<unknown>>();
const mockAliasCount = jest.fn<(args?: unknown) => Promise<number>>();
const mockDomainCount = jest.fn<(args?: unknown) => Promise<number>>();
const mockAliasAggregate = jest.fn<(args?: unknown) => Promise<{ _sum: { forwardCount: number | null } }>>();

const mockIsRedisConnected = jest.fn<() => boolean>();
const mockGetCachedStats = jest.fn<() => Promise<unknown>>();
const mockCacheStats = jest.fn<(stats: unknown) => Promise<void>>();

jest.mock('../../../services/database', () => ({
  __esModule: true,
  default: {
    $queryRaw: (...args: []) => mockQueryRaw(...args),
    alias: {
      count: (args?: unknown) => mockAliasCount(args),
      aggregate: (args?: unknown) => mockAliasAggregate(args),
    },
    domain: {
      count: (args?: unknown) => mockDomainCount(args),
    },
  },
}));

jest.mock('../../../services/redis', () => ({
  getRedisClient: jest.fn(() => null),
  isRedisConnected: () => mockIsRedisConnected(),
  getCachedStats: () => mockGetCachedStats(),
  cacheStats: (stats: unknown) => mockCacheStats(stats),
  checkRateLimit: jest.fn(async () => ({ allowed: true, remaining: 5, resetAt: new Date() })),
  invalidateAliasCache: jest.fn(),
  invalidateDomainsCache: jest.fn(),
  getCachedAlias: jest.fn(async () => null),
  cacheAlias: jest.fn(),
  getCachedDomains: jest.fn(async () => null),
  cacheDomains: jest.fn(),
}));

import app from '../../../app';

describe('GET /api/v1/health', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns 200 healthy when DB and Redis are up', async () => {
    mockQueryRaw.mockResolvedValue([1]);
    mockIsRedisConnected.mockReturnValue(true);

    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      status: 'healthy',
      checks: { database: true, redis: true },
    });
    expect(typeof res.body.timestamp).toBe('string');
    expect(Number.isNaN(Date.parse(res.body.timestamp))).toBe(false);
  });

  it('returns 200 degraded when Redis is down', async () => {
    mockQueryRaw.mockResolvedValue([1]);
    mockIsRedisConnected.mockReturnValue(false);

    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      status: 'degraded',
      checks: { database: true, redis: false },
    });
  });

  it('returns 503 unhealthy when DB is down', async () => {
    mockQueryRaw.mockRejectedValue(new Error('DB unreachable'));
    mockIsRedisConnected.mockReturnValue(true);

    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      success: false,
      status: 'unhealthy',
      checks: { database: false, redis: true },
    });
  });
});

describe('GET /api/v1/stats', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns cached stats without hitting the database on cache hit', async () => {
    const cached = {
      totalAliases: 42,
      activeAliases: 30,
      domainsCount: 2,
      totalEmailsForwarded: 1500,
    };
    mockGetCachedStats.mockResolvedValue(cached);

    const res = await request(app).get('/api/v1/stats');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: cached });
    expect(mockAliasCount).not.toHaveBeenCalled();
    expect(mockDomainCount).not.toHaveBeenCalled();
    expect(mockAliasAggregate).not.toHaveBeenCalled();
    expect(mockCacheStats).not.toHaveBeenCalled();
  });

  it('aggregates from DB and caches result on cache miss', async () => {
    mockGetCachedStats.mockResolvedValue(null);
    mockAliasCount.mockResolvedValueOnce(10).mockResolvedValueOnce(7);
    mockDomainCount.mockResolvedValue(3);
    mockAliasAggregate.mockResolvedValue({ _sum: { forwardCount: null } });
    mockCacheStats.mockResolvedValue(undefined);

    const res = await request(app).get('/api/v1/stats');

    const expected = {
      totalAliases: 10,
      activeAliases: 7,
      domainsCount: 3,
      totalEmailsForwarded: 0,
    };
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: expected });
    expect(mockAliasCount).toHaveBeenNthCalledWith(1, undefined);
    expect(mockAliasCount).toHaveBeenNthCalledWith(2, { where: { isActive: true } });
    expect(mockDomainCount).toHaveBeenCalledWith({ where: { isActive: true } });
    expect(mockAliasAggregate).toHaveBeenCalledWith({ _sum: { forwardCount: true } });
    expect(mockCacheStats).toHaveBeenCalledWith(expected);
  });

  it('returns 500 when DB aggregation fails', async () => {
    mockGetCachedStats.mockResolvedValue(null);
    mockAliasCount.mockRejectedValue(new Error('DB error'));

    const res = await request(app).get('/api/v1/stats');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Failed to get statistics' });
  });
});
