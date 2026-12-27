/**
 * Unit tests for aliasCleanup: accurate domain aliasCount resync and full cleanup sweeps.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

jest.mock('../../../services/database', () => ({
  __esModule: true,
  default: {
    alias: { findMany: jest.fn(), deleteMany: jest.fn(), count: jest.fn() },
    domain: { update: jest.fn() },
    verificationToken: { deleteMany: jest.fn() },
    emailLog: { deleteMany: jest.fn() },
  },
}));

jest.mock('../../../services/redis', () => ({
  invalidateAliasCache: jest.fn(async () => undefined),
  invalidateDomainsCache: jest.fn(async () => undefined),
}));

jest.mock('../../../utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import prisma from '../../../services/database';
import * as redis from '../../../services/redis';
import { deleteAliasesWhere, runCleanup } from '../../../services/aliasCleanup';

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = prisma as any;

describe('aliasCleanup', () => {
  const savedDeleteExpired = process.env.DELETE_EXPIRED_ALIASES;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.DELETE_EXPIRED_ALIASES;
  });

  afterEach(() => {
    if (savedDeleteExpired === undefined) delete process.env.DELETE_EXPIRED_ALIASES;
    else process.env.DELETE_EXPIRED_ALIASES = savedDeleteExpired;
  });

  it('resyncs domain.aliasCount from actual alias rows even when fewer rows were deleted than fetched', async () => {
    db.alias.findMany.mockResolvedValue([
      { id: 'a1', fullAddress: 'a1@test.com', domainId: 'd1' },
      { id: 'a2', fullAddress: 'a2@test.com', domainId: 'd1' },
    ]);
    // Simulate a2 already deleted concurrently before deleteMany ran
    db.alias.deleteMany.mockResolvedValue({ count: 1 });
    db.alias.count.mockResolvedValue(3);
    db.domain.update.mockResolvedValue({});

    const count = await deleteAliasesWhere({ emailVerified: false });

    expect(count).toBe(1);
    expect(db.alias.count).toHaveBeenCalledWith({ where: { domainId: 'd1' } });
    expect(db.domain.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: { aliasCount: 3 },
    });
    expect(redis.invalidateAliasCache).toHaveBeenCalledWith('a1@test.com');
    expect(redis.invalidateAliasCache).toHaveBeenCalledWith('a2@test.com');
    expect(redis.invalidateDomainsCache).toHaveBeenCalledTimes(1);
  });

  it('runCleanup deletes expired aliases by default, plus unverified, disabled, tokens, and logs', async () => {
    db.verificationToken.deleteMany.mockResolvedValue({ count: 1 });
    db.emailLog.deleteMany.mockResolvedValue({ count: 4 });
    db.alias.findMany
      .mockResolvedValueOnce([{ id: 'exp1', fullAddress: 'exp1@test.com', domainId: 'd1' }])
      .mockResolvedValueOnce([{ id: 'unv1', fullAddress: 'unv1@test.com', domainId: 'd1' }])
      .mockResolvedValueOnce([{ id: 'dis1', fullAddress: 'dis1@test.com', domainId: 'd1' }]);
    db.alias.deleteMany.mockResolvedValue({ count: 1 });
    db.alias.count.mockResolvedValue(0);
    db.domain.update.mockResolvedValue({});

    const summary = await runCleanup();

    expect(summary).toEqual({
      expiredTokens: 1,
      expiredAliases: 1,
      unverifiedAliases: 1,
      disabledAliases: 1,
      oldLogs: 4,
    });
  });

  it('runCleanup skips expired aliases when DELETE_EXPIRED_ALIASES=false', async () => {
    process.env.DELETE_EXPIRED_ALIASES = 'false';
    db.verificationToken.deleteMany.mockResolvedValue({ count: 0 });
    db.emailLog.deleteMany.mockResolvedValue({ count: 0 });
    db.alias.findMany.mockResolvedValue([]);

    const summary = await runCleanup();

    expect(summary.expiredAliases).toBe(0);
    expect(db.alias.findMany).toHaveBeenCalledTimes(2); // only unverified + disabled
  });

  it('continues past a full batch concurrently deleted between findMany and deleteMany', async () => {
    const fullBatch = Array.from({ length: 500 }, (_, i) => ({
      id: `a${i}`,
      fullAddress: `a${i}@test.com`,
      domainId: 'd1',
    }));
    const nextBatch = [{ id: 'b1', fullAddress: 'b1@test.com', domainId: 'd2' }];

    db.alias.findMany.mockResolvedValueOnce(fullBatch).mockResolvedValueOnce(nextBatch);
    db.alias.deleteMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    db.alias.count.mockResolvedValue(0);
    db.domain.update.mockResolvedValue({});

    const count = await deleteAliasesWhere({ isActive: false });

    expect(count).toBe(1);
    expect(db.alias.findMany).toHaveBeenCalledTimes(2);
    expect(db.alias.deleteMany).toHaveBeenCalledTimes(2);
    expect(db.domain.update).toHaveBeenCalledWith({
      where: { id: 'd2' },
      data: { aliasCount: 0 },
    });
    expect(redis.invalidateDomainsCache).toHaveBeenCalledTimes(1);
  });

  it('stops after repeated empty deletes so undeletable rows cannot loop forever', async () => {
    const fullBatch = Array.from({ length: 500 }, (_, i) => ({
      id: `stuck${i}`,
      fullAddress: `stuck${i}@test.com`,
      domainId: 'd1',
    }));

    db.alias.findMany.mockResolvedValue(fullBatch);
    db.alias.deleteMany.mockResolvedValue({ count: 0 });

    const count = await deleteAliasesWhere({ isActive: false });

    expect(count).toBe(0);
    expect(db.alias.findMany).toHaveBeenCalledTimes(5);
    expect(redis.invalidateDomainsCache).not.toHaveBeenCalled();
  });
});
