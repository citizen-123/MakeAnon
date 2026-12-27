/**
 * lazyLimiter unit tests
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';

const mockGetRedisClient = jest.fn();
jest.mock('../../../services/redis', () => ({
  getRedisClient: () => mockGetRedisClient(),
}));

const mockRedisStore = jest.fn();
jest.mock('rate-limit-redis', () => ({
  __esModule: true,
  default: function RedisStore(opts: unknown) {
    mockRedisStore(opts);
    return {
      init: () => undefined,
      increment: async () => ({ totalHits: 1, resetTime: new Date(Date.now() + 60_000) }),
      decrement: async () => undefined,
      resetKey: async () => undefined,
    };
  },
}));

import { lazyLimiter } from '../../../middleware/rateLimiter';

function invoke(middleware: ReturnType<typeof lazyLimiter>) {
  const req = {
    ip: '127.0.0.1',
    headers: {},
    app: { get: () => false },
    method: 'GET',
    path: '/test',
  } as unknown as Request;
  const res = {
    statusCode: 200,
    headers: {} as Record<string, unknown>,
    setHeader(k: string, v: unknown) {
      this.headers[k] = v;
    },
    getHeader(k: string) {
      return this.headers[k];
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    send() {
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;

  return new Promise<{ statusCode: number; nextCalled: boolean }>((resolve) => {
    const next = (() => {
      resolve({ statusCode: res.statusCode, nextCalled: true });
    }) as unknown as NextFunction;
    middleware(req, res, next);
    setTimeout(() => resolve({ statusCode: res.statusCode, nextCalled: false }), 10);
  });
}

describe('lazyLimiter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ doNotFake: ['setTimeout'] });
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('uses Redis immediately when Redis is ready on the first request', async () => {
    mockGetRedisClient.mockReturnValue({ status: 'ready', call: jest.fn() });
    const middleware = lazyLimiter('rl:test:', { windowMs: 60_000, limit: 10 });

    const result = await invoke(middleware);
    expect(result.nextCalled).toBe(true);
    expect(mockRedisStore).toHaveBeenCalledTimes(1);

    // Subsequent requests keep using the cached Redis limiter without recreating the store
    jest.advanceTimersByTime(60_000);
    await invoke(middleware);
    expect(mockRedisStore).toHaveBeenCalledTimes(1);
    expect(mockGetRedisClient).toHaveBeenCalledTimes(1);
  });

  it('falls back to in-memory, throttles retries, and upgrades once Redis becomes ready', async () => {
    mockGetRedisClient.mockReturnValue({ status: 'connecting', call: jest.fn() });
    const middleware = lazyLimiter('rl:recover:', { windowMs: 60_000, limit: 10 });

    // First request falls back to in-memory
    const r1 = await invoke(middleware);
    expect(r1.nextCalled).toBe(true);
    expect(mockRedisStore).toHaveBeenCalledTimes(0);
    expect(mockGetRedisClient).toHaveBeenCalledTimes(1);

    // Within backoff window, does not retry Redis
    jest.advanceTimersByTime(5_000);
    await invoke(middleware);
    expect(mockGetRedisClient).toHaveBeenCalledTimes(1);

    // After backoff window while still down, retries Redis and stays in-memory
    jest.advanceTimersByTime(5_000);
    await invoke(middleware);
    expect(mockGetRedisClient).toHaveBeenCalledTimes(2);
    expect(mockRedisStore).toHaveBeenCalledTimes(0);

    // Redis recovers; next request after backoff upgrades to Redis store
    mockGetRedisClient.mockReturnValue({ status: 'ready', call: jest.fn() });
    jest.advanceTimersByTime(10_000);
    const r4 = await invoke(middleware);
    expect(r4.nextCalled).toBe(true);
    expect(mockGetRedisClient).toHaveBeenCalledTimes(3);
    expect(mockRedisStore).toHaveBeenCalledTimes(1);

    // Once upgraded, stops checking Redis on later requests
    jest.advanceTimersByTime(60_000);
    await invoke(middleware);
    expect(mockGetRedisClient).toHaveBeenCalledTimes(3);
    expect(mockRedisStore).toHaveBeenCalledTimes(1);
  });

  it('preserves in-memory rate limit counts when Redis remains unavailable across retries', async () => {
    mockGetRedisClient.mockReturnValue(null);
    const middleware = lazyLimiter('rl:preserve:', { windowMs: 60_000, limit: 1 });

    // First request consumes the single allowed hit
    const r1 = await invoke(middleware);
    expect(r1.nextCalled).toBe(true);

    // After retry interval with Redis still down, the in-memory limiter must NOT be reset
    jest.advanceTimersByTime(10_000);
    const r2 = await invoke(middleware);
    expect(r2.nextCalled).toBe(false);
    expect(r2.statusCode).toBe(429);
    expect(mockGetRedisClient).toHaveBeenCalledTimes(2);
    expect(mockRedisStore).toHaveBeenCalledTimes(0);
  });
});
