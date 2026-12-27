/**
 * Redis service: lifecycle, caching helpers, and disconnected/error paths
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

type EventHandler = (...args: any[]) => void;

const handlers: Record<string, EventHandler> = {};
let capturedOptions: { maxRetriesPerRequest?: number; retryStrategy?: (times: number) => number; lazyConnect?: boolean } | undefined;

const mockClient = {
  on: jest.fn((event: string, cb: EventHandler) => {
    handlers[event] = cb;
  }),
  connect: jest.fn<() => Promise<void>>(),
  quit: jest.fn<() => Promise<string>>(),
  get: jest.fn<(key: string) => Promise<string | null>>(),
  setex: jest.fn<(key: string, ttl: number, val: string) => Promise<string>>(),
  del: jest.fn<(key: string) => Promise<number>>(),
  exists: jest.fn<(key: string) => Promise<number>>(),
  set: jest.fn<(...args: any[]) => Promise<string | null>>(),
};

const MockRedis = jest.fn((_url: string, opts: typeof capturedOptions) => {
  capturedOptions = opts;
  return mockClient;
});

jest.mock('ioredis', () => ({
  __esModule: true,
  default: MockRedis,
}));

jest.mock('../../../utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import * as redisService from '../../../services/redis';
import logger from '../../../utils/logger';

describe('redis lifecycle & caching', () => {
  beforeEach(() => {
    for (const k of Object.keys(handlers)) delete handlers[k];
    capturedOptions = undefined;
    jest.clearAllMocks();
    mockClient.connect.mockResolvedValue(undefined);
    mockClient.quit.mockResolvedValue('OK');
    mockClient.get.mockResolvedValue(null);
    mockClient.setex.mockResolvedValue('OK');
    mockClient.del.mockResolvedValue(1);
    mockClient.exists.mockResolvedValue(0);
    mockClient.set.mockResolvedValue('OK');
  });

  afterEach(async () => {
    await redisService.disconnectRedis();
  });

  describe('getRedisClient & events', () => {
    it('creates a singleton client and configures retryStrategy with 2000ms cap', () => {
      const first = redisService.getRedisClient();
      const second = redisService.getRedisClient();

      expect(first).toBe(mockClient);
      expect(second).toBe(first);
      expect(MockRedis).toHaveBeenCalledTimes(1);
      expect(capturedOptions?.lazyConnect).toBe(true);
      expect(capturedOptions?.maxRetriesPerRequest).toBe(3);
      expect(capturedOptions?.retryStrategy?.(1)).toBe(50);
      expect(capturedOptions?.retryStrategy?.(10)).toBe(500);
      expect(capturedOptions?.retryStrategy?.(100)).toBe(2000);
    });

    it('updates connection state and logs on connect, error, and close events', () => {
      redisService.getRedisClient();
      expect(redisService.isRedisConnected()).toBe(false);

      handlers.connect();
      expect(redisService.isRedisConnected()).toBe(true);
      expect(logger.info).toHaveBeenCalledWith('Redis connected');

      handlers.error(new Error('socket lost'));
      expect(redisService.isRedisConnected()).toBe(false);
      expect(logger.error).toHaveBeenCalledWith('Redis error:', 'socket lost');

      handlers.connect();
      expect(redisService.isRedisConnected()).toBe(true);

      handlers.close();
      expect(redisService.isRedisConnected()).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith('Redis connection closed');
    });

    it('returns null and logs when Redis constructor throws', () => {
      MockRedis.mockImplementationOnce(() => {
        throw new Error('bad url');
      });

      expect(redisService.getRedisClient()).toBeNull();
      expect(logger.error).toHaveBeenCalledWith('Failed to create Redis client:', expect.any(Error));
    });
  });

  describe('connectRedis & disconnectRedis', () => {
    it('returns true when client.connect resolves', async () => {
      expect(await redisService.connectRedis()).toBe(true);
      expect(mockClient.connect).toHaveBeenCalledTimes(1);
    });

    it('returns false and logs when client.connect rejects', async () => {
      mockClient.connect.mockRejectedValueOnce(new Error('ECONNREFUSED'));

      expect(await redisService.connectRedis()).toBe(false);
      expect(logger.error).toHaveBeenCalledWith('Failed to connect to Redis:', expect.any(Error));
    });

    it('returns false when getRedisClient returns null', async () => {
      MockRedis.mockImplementationOnce(() => {
        throw new Error('init failed');
      });

      expect(await redisService.connectRedis()).toBe(false);
      expect(mockClient.connect).not.toHaveBeenCalled();
    });

    it('quits and resets client state on disconnect, and is a no-op when already disconnected', async () => {
      await redisService.disconnectRedis();
      expect(mockClient.quit).not.toHaveBeenCalled();

      redisService.getRedisClient();
      handlers.connect();
      expect(redisService.isRedisConnected()).toBe(true);

      await redisService.disconnectRedis();
      expect(mockClient.quit).toHaveBeenCalledTimes(1);
      expect(redisService.isRedisConnected()).toBe(false);
    });
  });

  describe('cacheGet / cacheSet / cacheDelete', () => {
    it('returns null/false without calling Redis when disconnected', async () => {
      expect(await redisService.cacheGet('k')).toBeNull();
      expect(await redisService.cacheSet('k', { a: 1 })).toBe(false);
      expect(await redisService.cacheDelete('k')).toBe(false);

      expect(mockClient.get).not.toHaveBeenCalled();
      expect(mockClient.setex).not.toHaveBeenCalled();
      expect(mockClient.del).not.toHaveBeenCalled();
    });

    it('reads, writes (with default and custom TTL), and deletes when connected', async () => {
      redisService.getRedisClient();
      handlers.connect();

      expect(await redisService.cacheSet('item:1', { ok: true })).toBe(true);
      expect(mockClient.setex).toHaveBeenCalledWith('emask:item:1', 300, '{"ok":true}');

      expect(await redisService.cacheSet('item:2', 'x', 60)).toBe(true);
      expect(mockClient.setex).toHaveBeenCalledWith('emask:item:2', 60, '"x"');

      mockClient.get.mockResolvedValueOnce('{"ok":true}');
      expect(await redisService.cacheGet<{ ok: boolean }>('item:1')).toEqual({ ok: true });
      expect(mockClient.get).toHaveBeenCalledWith('emask:item:1');

      mockClient.get.mockResolvedValueOnce(null);
      expect(await redisService.cacheGet('missing')).toBeNull();

      expect(await redisService.cacheDelete('item:1')).toBe(true);
      expect(mockClient.del).toHaveBeenCalledWith('emask:item:1');
    });

    it('catches errors and returns null/false with error logging', async () => {
      redisService.getRedisClient();
      handlers.connect();

      mockClient.get.mockRejectedValueOnce(new Error('get fail'));
      expect(await redisService.cacheGet('k')).toBeNull();
      expect(logger.error).toHaveBeenCalledWith('Cache get error:', expect.any(Error));

      mockClient.get.mockResolvedValueOnce('{invalid json');
      expect(await redisService.cacheGet('k')).toBeNull();
      expect(logger.error).toHaveBeenCalledWith('Cache get error:', expect.any(SyntaxError));

      mockClient.setex.mockRejectedValueOnce(new Error('set fail'));
      expect(await redisService.cacheSet('k', 1)).toBe(false);
      expect(logger.error).toHaveBeenCalledWith('Cache set error:', expect.any(Error));

      mockClient.del.mockRejectedValueOnce(new Error('del fail'));
      expect(await redisService.cacheDelete('k')).toBe(false);
      expect(logger.error).toHaveBeenCalledWith('Cache delete error:', expect.any(Error));
    });
  });

  describe('checkRateLimit disconnected', () => {
    it('fails open with warning when Redis is not connected', async () => {
      const before = Date.now();
      const result = await redisService.checkRateLimit('user:1', 5, 60);

      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(4);
      expect(result.resetAt.getTime()).toBeGreaterThanOrEqual(before + 60_000);
      expect(logger.warn).toHaveBeenCalledWith(
        'Rate limiting unavailable - Redis not connected, failing open'
      );
    });
  });

  describe('delivery records disconnected & error paths', () => {
    it('returns false when disconnected', async () => {
      expect(await redisService.isDeliveryRecorded('d1')).toBe(false);
      expect(await redisService.recordDelivery('d1')).toBe(false);
      expect(mockClient.exists).not.toHaveBeenCalled();
      expect(mockClient.set).not.toHaveBeenCalled();
    });

    it('returns false and warns when Redis throws', async () => {
      redisService.getRedisClient();
      handlers.connect();

      mockClient.exists.mockRejectedValueOnce(new Error('exists fail'));
      expect(await redisService.isDeliveryRecorded('d1')).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith('Delivery record lookup error:', expect.any(Error));

      mockClient.set.mockRejectedValueOnce(new Error('set fail'));
      expect(await redisService.recordDelivery('d1')).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith('Delivery record store error:', expect.any(Error));
    });
  });

  describe('alias, domain, and stats cache helpers', () => {
    beforeEach(() => {
      redisService.getRedisClient();
      handlers.connect();
    });

    it('caches, retrieves, and invalidates aliases with lowercased keys and 60s TTL', async () => {
      await redisService.cacheAlias('Alice@Example.COM', { id: 1 });
      expect(mockClient.setex).toHaveBeenCalledWith('emask:alias:alice@example.com', 60, '{"id":1}');

      mockClient.get.mockResolvedValueOnce('{"id":1}');
      expect(await redisService.getCachedAlias('ALICE@example.com')).toEqual({ id: 1 });
      expect(mockClient.get).toHaveBeenCalledWith('emask:alias:alice@example.com');

      await redisService.invalidateAliasCache('Alice@Example.COM');
      expect(mockClient.del).toHaveBeenCalledWith('emask:alias:alice@example.com');
    });

    it('caches, retrieves, and invalidates active domains (including names key) with 300s TTL', async () => {
      await redisService.cacheDomains(['example.com']);
      expect(mockClient.setex).toHaveBeenCalledWith('emask:domains:active', 300, '["example.com"]');

      mockClient.get.mockResolvedValueOnce('["example.com"]');
      expect(await redisService.getCachedDomains()).toEqual(['example.com']);
      expect(mockClient.get).toHaveBeenCalledWith('emask:domains:active');

      await redisService.invalidateDomainsCache();
      expect(mockClient.del).toHaveBeenCalledWith('emask:domains:active');
      expect(mockClient.del).toHaveBeenCalledWith('emask:domains:active:names');
    });

    it('caches and retrieves global stats with 60s TTL', async () => {
      await redisService.cacheStats({ total: 42 });
      expect(mockClient.setex).toHaveBeenCalledWith('emask:stats:global', 60, '{"total":42}');

      mockClient.get.mockResolvedValueOnce('{"total":42}');
      expect(await redisService.getCachedStats()).toEqual({ total: 42 });
      expect(mockClient.get).toHaveBeenCalledWith('emask:stats:global');
    });
  });
});
