/**
 * Alias controller unit tests (focused on uncovered branches and error paths)
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import type { Request, Response } from 'express';

jest.mock('../../../services/database', () => ({
  __esModule: true,
  default: {
    user: { findUnique: jest.fn() },
    alias: {
      count: jest.fn(),
      aggregate: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    emailLog: {
      findMany: jest.fn(),
      count: jest.fn(),
    },
    domain: { update: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock('../../../services/domainService', () => ({
  getDefaultDomain: jest.fn(),
  getDomainById: jest.fn(),
}));

jest.mock('../../../services/verificationService', () => ({
  sendAliasVerificationEmail: jest.fn(),
  sendManagementLinkEmail: jest.fn(),
}));

jest.mock('../../../services/redis', () => ({
  checkRateLimit: jest.fn(),
  invalidateAliasCache: jest.fn(),
  invalidateDomainsCache: jest.fn(),
}));

jest.mock('../../../utils/encryption', () => ({
  encryptEmail: jest.fn(() => ({ ciphertext: 'enc', iv: 'iv', salt: 'salt', authTag: 'tag' })),
  decryptStoredEmail: jest.fn(() => 'dest@example.com'),
  hashEmail: jest.fn(() => 'hashed-email'),
}));

jest.mock('../../../utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import prisma from '../../../services/database';
import { getDefaultDomain } from '../../../services/domainService';
import { checkRateLimit, invalidateAliasCache } from '../../../services/redis';
import {
  getStats,
  getEmailLogs,
  updateAlias,
  createPublicAlias,
  deleteAlias,
  deleteAliasByToken,
  getAlias,
  toggleAlias,
} from '../../../controllers/aliasController';
import { AuthenticatedRequest } from '../../../types';

type AnyMock = jest.Mock<(...args: any[]) => any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const mockUserFindUnique = prisma.user.findUnique as unknown as AnyMock;
const mockAliasCount = prisma.alias.count as unknown as AnyMock;
const mockAliasAggregate = prisma.alias.aggregate as unknown as AnyMock;
const mockAliasFindMany = prisma.alias.findMany as unknown as AnyMock;
const mockAliasFindFirst = prisma.alias.findFirst as unknown as AnyMock;
const mockAliasFindUnique = prisma.alias.findUnique as unknown as AnyMock;
const mockAliasUpdate = prisma.alias.update as unknown as AnyMock;
const mockEmailLogFindMany = prisma.emailLog.findMany as unknown as AnyMock;
const mockEmailLogCount = prisma.emailLog.count as unknown as AnyMock;
const mockTransaction = prisma.$transaction as unknown as AnyMock;
const mockGetDefaultDomain = getDefaultDomain as unknown as AnyMock;
const mockCheckRateLimit = checkRateLimit as unknown as AnyMock;
const mockInvalidateAliasCache = invalidateAliasCache as unknown as AnyMock;

const sampleAlias = {
  id: 'alias-1',
  alias: 'test1234',
  domainId: 'dom-1',
  fullAddress: 'test1234@mask.example.com',
  destinationEmail: 'enc',
  destinationIv: 'iv',
  destinationSalt: 'salt',
  destinationAuthTag: 'tag',
  destinationHash: 'hashed-email',
  isEncrypted: true,
  emailVerified: true,
  isActive: true,
  replyEnabled: false,
  disabledAt: null,
  expiresAt: null,
  domain: { id: 'dom-1', domain: 'mask.example.com' },
};

function mockRes() {
  return {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
}

function authReq(overrides: Partial<AuthenticatedRequest> = {}): AuthenticatedRequest {
  return {
    user: { id: 'user-1' },
    params: {},
    query: {},
    body: {},
    ...overrides,
  } as unknown as AuthenticatedRequest;
}

describe('aliasController.getStats', () => {
  beforeEach(() => jest.clearAllMocks());

  it('returns stats with null forward sum mapped to 0 and recentActivity', async () => {
    const recent = [
      {
        id: 'alias-1',
        alias: 'test1234',
        fullAddress: 'test1234@mask.example.com',
        label: 'Shop',
        lastForwardAt: new Date('2026-01-01T00:00:00.000Z'),
        forwardCount: 3,
      },
    ];
    mockUserFindUnique.mockResolvedValueOnce({ maxAliases: 25 });
    mockAliasCount.mockResolvedValueOnce(5).mockResolvedValueOnce(3);
    mockAliasAggregate.mockResolvedValueOnce({ _sum: { forwardCount: null } });
    mockAliasFindMany.mockResolvedValueOnce(recent);

    const res = mockRes();
    await getStats(authReq(), res as unknown as Response);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: {
        totalAliases: 5,
        activeAliases: 3,
        inactiveAliases: 2,
        totalForwarded: 0,
        maxAliases: 25,
        recentActivity: recent,
      },
    });
  });

  it('falls back to default maxAliases when user has none', async () => {
    mockUserFindUnique.mockResolvedValueOnce(null);
    mockAliasCount.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    mockAliasAggregate.mockResolvedValueOnce({ _sum: { forwardCount: 7 } });
    mockAliasFindMany.mockResolvedValueOnce([]);

    const res = mockRes();
    await getStats(authReq(), res as unknown as Response);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: {
        totalAliases: 1,
        activeAliases: 1,
        inactiveAliases: 0,
        totalForwarded: 7,
        maxAliases: 100,
        recentActivity: [],
      },
    });
  });

  it('returns 500 on database error', async () => {
    mockUserFindUnique.mockRejectedValueOnce(new Error('db fail'));
    const res = mockRes();
    await getStats(authReq(), res as unknown as Response);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Failed to get statistics' });
  });
});

describe('aliasController.getEmailLogs', () => {
  beforeEach(() => jest.clearAllMocks());

  it('applies aliasId and status filters and returns pagination metadata', async () => {
    const logs = [{ id: 'log-1', aliasId: 'alias-1', status: 'forwarded' }];
    mockEmailLogFindMany.mockResolvedValueOnce(logs);
    mockEmailLogCount.mockResolvedValueOnce(45);

    const res = mockRes();
    await getEmailLogs(
      authReq({ query: { aliasId: 'alias-1', status: 'forwarded', page: '2', limit: '20' } }),
      res as unknown as Response
    );

    expect(mockEmailLogFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-1', aliasId: 'alias-1', status: 'forwarded' },
        skip: 20,
        take: 20,
      })
    );
    expect(mockEmailLogCount).toHaveBeenCalledWith({
      where: { userId: 'user-1', aliasId: 'alias-1', status: 'forwarded' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: {
        items: logs,
        pagination: {
          page: 2,
          limit: 20,
          total: 45,
          totalPages: 3,
        },
      },
    });
  });

  it('returns 400 when aliasId or status is not a string', async () => {
    for (const query of [{ aliasId: ['a', 'b'] }, { status: { eq: 'forwarded' } }]) {
      const res = mockRes();
      await getEmailLogs(authReq({ query }), res as unknown as Response);
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ success: false, error: 'Invalid filter parameters' });
    }
    expect(mockEmailLogFindMany).not.toHaveBeenCalled();
  });

  it('returns 500 on database error', async () => {
    mockEmailLogFindMany.mockRejectedValueOnce(new Error('db fail'));
    const res = mockRes();
    await getEmailLogs(authReq(), res as unknown as Response);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Failed to get email logs' });
  });
});

describe('aliasController.updateAlias', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockInvalidateAliasCache.mockResolvedValue(undefined);
  });

  it('clears expiresAt when set to null', async () => {
    mockAliasFindFirst.mockResolvedValueOnce(sampleAlias);
    mockAliasUpdate.mockResolvedValueOnce({ ...sampleAlias, expiresAt: null });

    const res = mockRes();
    await updateAlias(
      authReq({ params: { id: 'alias-1' }, body: { expiresAt: null } }),
      res as unknown as Response
    );

    expect(mockAliasUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'alias-1' },
        data: { expiresAt: null },
      })
    );
    expect(res.statusCode).toBe(200);
  });

  it('sets expiresAt when given a valid future ISO date', async () => {
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    mockAliasFindFirst.mockResolvedValueOnce(sampleAlias);
    mockAliasUpdate.mockResolvedValueOnce({ ...sampleAlias, expiresAt: new Date(future) });

    const res = mockRes();
    await updateAlias(
      authReq({ params: { id: 'alias-1' }, body: { expiresAt: future } }),
      res as unknown as Response
    );

    expect(mockAliasUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { expiresAt: new Date(future) },
      })
    );
    expect(res.statusCode).toBe(200);
  });

  it('returns 400 for past, invalid, non-string, or >365d expiresAt', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const tooFar = new Date(Date.now() + 400 * 24 * 60 * 60 * 1000).toISOString();

    for (const expiresAt of [past, 'not-a-date', 123456, tooFar]) {
      const res = mockRes();
      await updateAlias(
        authReq({ params: { id: 'alias-1' }, body: { expiresAt } }),
        res as unknown as Response
      );
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({
        success: false,
        error: 'expiresAt must be null or an ISO date within 365 days',
      });
    }
    expect(mockAliasFindFirst).not.toHaveBeenCalled();
  });

  it('returns 400 for non-boolean isActive or replyEnabled', async () => {
    for (const body of [{ isActive: 'true' }, { replyEnabled: 1 }]) {
      const res = mockRes();
      await updateAlias(authReq({ params: { id: 'alias-1' }, body }), res as unknown as Response);
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({
        success: false,
        error: 'isActive and replyEnabled must be booleans',
      });
    }
    expect(mockAliasFindFirst).not.toHaveBeenCalled();
  });

  it('returns 500 on database error', async () => {
    mockAliasFindFirst.mockRejectedValueOnce(new Error('db fail'));
    const res = mockRes();
    await updateAlias(
      authReq({ params: { id: 'alias-1' }, body: { label: 'Updated' } }),
      res as unknown as Response
    );
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Failed to update alias' });
  });
});

describe('aliasController.createPublicAlias error and validation branches', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCheckRateLimit.mockResolvedValue({ allowed: true, resetAt: new Date(Date.now() + 60_000) });
    mockGetDefaultDomain.mockResolvedValue({ id: 'dom-1', domain: 'mask.example.com' });
  });

  function pubReq(body: Record<string, unknown>): Request {
    return { ip: '127.0.0.1', body } as unknown as Request;
  }

  it('maps P2002 to 409, P2034 to 409, and generic error to 500', async () => {
    mockTransaction.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    const dupRes = mockRes();
    await createPublicAlias(pubReq({ destinationEmail: 'user@example.com' }), dupRes as unknown as Response);
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.body).toEqual({
      success: false,
      error: 'This alias is already taken. Please choose a different one.',
    });

    mockTransaction.mockRejectedValueOnce(Object.assign(new Error('serialization'), { code: 'P2034' }));
    const retryRes = mockRes();
    await createPublicAlias(pubReq({ destinationEmail: 'user@example.com' }), retryRes as unknown as Response);
    expect(retryRes.statusCode).toBe(409);
    expect(retryRes.body).toEqual({
      success: false,
      error: 'Too many concurrent requests. Please try again.',
    });

    mockTransaction.mockRejectedValueOnce(new Error('unexpected'));
    const errRes = mockRes();
    await createPublicAlias(pubReq({ destinationEmail: 'user@example.com' }), errRes as unknown as Response);
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body).toEqual({ success: false, error: 'Failed to create alias' });
  });

  it('returns 400 for invalid domainId type and invalid expiresIn', async () => {
    const domRes = mockRes();
    await createPublicAlias(
      pubReq({ destinationEmail: 'user@example.com', domainId: 42 }),
      domRes as unknown as Response
    );
    expect(domRes.statusCode).toBe(400);
    expect(domRes.body).toEqual({ success: false, error: 'Invalid domain selected' });

    for (const expiresIn of [0, 9999, 'bad']) {
      const expRes = mockRes();
      await createPublicAlias(
        pubReq({ destinationEmail: 'user@example.com', expiresIn }),
        expRes as unknown as Response
      );
      expect(expRes.statusCode).toBe(400);
      expect((expRes.body as { error: string }).error).toMatch(/^expiresIn must be an integer number of days/);
    }
    expect(mockTransaction).not.toHaveBeenCalled();
  });
});

describe('aliasController delete/get/toggle error branches', () => {
  beforeEach(() => jest.clearAllMocks());

  it('deleteAlias returns 404 on P2025 and 500 on generic error', async () => {
    mockAliasFindFirst.mockResolvedValueOnce(sampleAlias);
    mockTransaction.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'P2025' }));
    const nfRes = mockRes();
    await deleteAlias(authReq({ params: { id: 'alias-1' } }), nfRes as unknown as Response);
    expect(nfRes.statusCode).toBe(404);
    expect(nfRes.body).toEqual({ success: false, error: 'Alias not found' });

    mockAliasFindFirst.mockResolvedValueOnce(sampleAlias);
    mockTransaction.mockRejectedValueOnce(new Error('db fail'));
    const errRes = mockRes();
    await deleteAlias(authReq({ params: { id: 'alias-1' } }), errRes as unknown as Response);
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body).toEqual({ success: false, error: 'Failed to delete alias' });
  });

  it('deleteAliasByToken returns 404 on P2025 and 500 on generic error', async () => {
    const tokenReq = { params: { token: 'tok-1' } } as unknown as Request;

    mockAliasFindUnique.mockResolvedValueOnce(sampleAlias);
    mockTransaction.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'P2025' }));
    const nfRes = mockRes();
    await deleteAliasByToken(tokenReq, nfRes as unknown as Response);
    expect(nfRes.statusCode).toBe(404);
    expect(nfRes.body).toEqual({
      success: false,
      error: 'Alias not found or invalid management token',
    });

    mockAliasFindUnique.mockResolvedValueOnce(sampleAlias);
    mockTransaction.mockRejectedValueOnce(new Error('db fail'));
    const errRes = mockRes();
    await deleteAliasByToken(tokenReq, errRes as unknown as Response);
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body).toEqual({ success: false, error: 'Failed to delete alias' });
  });

  it('getAlias and toggleAlias return 500 on database error', async () => {
    mockAliasFindFirst.mockRejectedValueOnce(new Error('db fail'));
    const getRes = mockRes();
    await getAlias(authReq({ params: { id: 'alias-1' } }), getRes as unknown as Response);
    expect(getRes.statusCode).toBe(500);
    expect(getRes.body).toEqual({ success: false, error: 'Failed to get alias' });

    mockAliasFindFirst.mockRejectedValueOnce(new Error('db fail'));
    const toggleRes = mockRes();
    await toggleAlias(authReq({ params: { id: 'alias-1' } }), toggleRes as unknown as Response);
    expect(toggleRes.statusCode).toBe(500);
    expect(toggleRes.body).toEqual({ success: false, error: 'Failed to toggle alias' });
  });
});
