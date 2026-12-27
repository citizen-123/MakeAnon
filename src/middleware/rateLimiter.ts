import { Request, Response, NextFunction } from 'express';
import rateLimit, { Options, RateLimitRequestHandler } from 'express-rate-limit';
import RedisStore from 'rate-limit-redis';
import { getRedisClient } from '../services/redis';

const defaultMessage = {
  success: false,
  error: 'Too many requests. Please try again later.',
};

/**
 * Use a shared Redis store when Redis is ready so limits hold across restarts;
 * otherwise fall back to express-rate-limit's in-memory store.
 */
function createRedisStore(prefix: string): RedisStore | undefined {
  try {
    const client = getRedisClient();
    if (!client || client.status !== 'ready' || typeof client.call !== 'function') {
      return undefined;
    }
    return new RedisStore({
      sendCommand: (...args: string[]) =>
        client.call(args[0], ...args.slice(1)) as Promise<string>,
      prefix,
    });
  } catch {
    return undefined;
  }
}

const REDIS_RETRY_INTERVAL_MS = 10_000;

/**
 * Build the limiter on first use (Redis connects after module load).
 * If Redis isn't ready yet, fall back to in-memory and retry periodically
 * so the limiter upgrades to Redis once it recovers.
 */
export function lazyLimiter(prefix: string, options: Partial<Options>) {
  let limiter: RateLimitRequestHandler | null = null;
  let usingRedis = false;
  let lastRedisAttempt = 0;

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (!limiter || (!usingRedis && now - lastRedisAttempt >= REDIS_RETRY_INTERVAL_MS)) {
      lastRedisAttempt = now;
      const store = createRedisStore(prefix);
      if (!limiter || store) {
        usingRedis = Boolean(store);
        limiter = rateLimit({
          message: defaultMessage,
          standardHeaders: true,
          legacyHeaders: false,
          // Fail open if Redis errors mid-request rather than locking everyone out
          passOnStoreError: true,
          validate: { creationStack: false },
          ...options,
          ...(store ? { store } : {}),
        });
      }
    }
    limiter(req, res, next);
  };
}
