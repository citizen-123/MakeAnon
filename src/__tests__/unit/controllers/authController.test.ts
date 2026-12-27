/**
 * Auth controller unit tests
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import type { Request, Response } from 'express';

jest.mock('bcryptjs', () => ({
  __esModule: true,
  default: {
    hash: jest.fn(),
    compare: jest.fn(),
  },
}));

jest.mock('../../../services/database', () => ({
  __esModule: true,
  default: {
    user: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

jest.mock('../../../middleware/auth', () => ({
  generateToken: jest.fn(),
}));

jest.mock('../../../utils/encryption', () => ({
  encryptEmail: jest.fn(),
  decryptStoredEmail: jest.fn(),
  hashEmail: jest.fn(),
}));

jest.mock('../../../services/redis', () => ({
  invalidateAliasCache: jest.fn(),
  invalidateDomainsCache: jest.fn(),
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

import bcrypt from 'bcryptjs';
import prisma from '../../../services/database';
import { generateToken } from '../../../middleware/auth';
import { encryptEmail, decryptStoredEmail, hashEmail } from '../../../utils/encryption';
import { invalidateAliasCache, invalidateDomainsCache } from '../../../services/redis';
import logger from '../../../utils/logger';
import {
  signup,
  login,
  getProfile,
  updateProfile,
  changePassword,
  deleteAccount,
} from '../../../controllers/authController';
import { AuthenticatedRequest } from '../../../types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyMock = jest.Mock<(...args: any[]) => any>;

const mockBcryptHash = bcrypt.hash as unknown as AnyMock;
const mockBcryptCompare = bcrypt.compare as unknown as AnyMock;
const mockUserFindUnique = prisma.user.findUnique as unknown as AnyMock;
const mockUserCreate = prisma.user.create as unknown as AnyMock;
const mockUserUpdate = prisma.user.update as unknown as AnyMock;
const mockTransaction = prisma.$transaction as unknown as AnyMock;
const mockGenerateToken = generateToken as unknown as AnyMock;
const mockEncryptEmail = encryptEmail as unknown as AnyMock;
const mockDecryptStoredEmail = decryptStoredEmail as unknown as AnyMock;
const mockHashEmail = hashEmail as unknown as AnyMock;
const mockInvalidateAliasCache = invalidateAliasCache as unknown as AnyMock;
const mockInvalidateDomainsCache = invalidateDomainsCache as unknown as AnyMock;
const mockLoggerWarn = logger.warn as unknown as AnyMock;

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

function authReq(body: unknown, userId = 'user-1'): AuthenticatedRequest {
  return { body, user: { id: userId } } as unknown as AuthenticatedRequest;
}

const storedUser = {
  id: 'user-1',
  email: 'cipher',
  emailIv: 'iv',
  emailSalt: 'salt',
  emailAuthTag: 'tag',
  isEmailEncrypted: true,
  password: '$2b$12$hashedpassword',
  name: 'Alice',
  isAdmin: false,
  isActive: true,
  emailVerified: true,
  maxAliases: 10,
  tokenVersion: 1,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  _count: { aliases: 2 },
};

beforeEach(() => {
  jest.clearAllMocks();
  mockHashEmail.mockImplementation((email: string) => `hash:${email.toLowerCase()}`);
  mockEncryptEmail.mockReturnValue({
    ciphertext: 'cipher',
    iv: 'iv',
    salt: 'salt',
    authTag: 'tag',
  });
  mockDecryptStoredEmail.mockReturnValue('alice@example.com');
  mockGenerateToken.mockReturnValue('jwt-token');
  mockBcryptHash.mockResolvedValue('new-hash');
  mockBcryptCompare.mockResolvedValue(true);
  mockInvalidateAliasCache.mockResolvedValue(undefined);
  mockInvalidateDomainsCache.mockResolvedValue(undefined);
});

describe('authController.signup', () => {
  it('returns 400 for invalid email', async () => {
    for (const body of [{ password: 'password123' }, { email: 'not-an-email', password: 'password123' }]) {
      const res = mockRes();
      await signup({ body } as Request, res as unknown as Response);
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ success: false, error: 'Please provide a valid email address' });
    }
  });

  it('returns 400 for missing or non-string password', async () => {
    for (const body of [{ email: 'alice@example.com' }, { email: 'alice@example.com', password: 123 }]) {
      const res = mockRes();
      await signup({ body } as Request, res as unknown as Response);
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ success: false, error: 'Password is required' });
    }
  });

  it('returns 409 when user already exists', async () => {
    mockUserFindUnique.mockResolvedValueOnce({ id: 'existing' });
    const res = mockRes();
    await signup({ body: { email: 'alice@example.com', password: 'password123' } } as Request, res as unknown as Response);
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ success: false, error: 'An account with this email already exists' });
  });

  it('returns 409 on Prisma P2002 unique constraint race', async () => {
    mockUserFindUnique.mockResolvedValueOnce(null);
    mockUserCreate.mockRejectedValueOnce({ code: 'P2002' });
    const res = mockRes();
    await signup({ body: { email: 'alice@example.com', password: 'password123' } } as Request, res as unknown as Response);
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ success: false, error: 'An account with this email already exists' });
  });

  it('returns 500 on unexpected DB error', async () => {
    mockUserFindUnique.mockRejectedValueOnce(new Error('db down'));
    const res = mockRes();
    await signup({ body: { email: 'alice@example.com', password: 'password123' } } as Request, res as unknown as Response);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Failed to create account' });
  });

  it('creates user and returns 201 with token', async () => {
    mockUserFindUnique.mockResolvedValueOnce(null);
    mockUserCreate.mockResolvedValueOnce(storedUser);
    const res = mockRes();
    await signup({ body: { email: 'Alice@Example.com', password: 'password123' } } as Request, res as unknown as Response);
    expect(mockUserCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isAdmin: false, name: null }),
      })
    );
    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({
      success: true,
      data: {
        user: {
          id: storedUser.id,
          email: 'alice@example.com',
          name: storedUser.name,
          isAdmin: false,
          maxAliases: storedUser.maxAliases,
          createdAt: storedUser.createdAt,
        },
        token: 'jwt-token',
      },
      message: 'Account created successfully',
    });
  });
});

describe('authController.login', () => {
  it('returns 400 when email is missing or not a string', async () => {
    for (const body of [{}, { email: 42, password: 'password123' }]) {
      const res = mockRes();
      await login({ body } as Request, res as unknown as Response);
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ success: false, error: 'Email is required' });
    }
  });

  it('handles non-string password as invalid credentials (401)', async () => {
    mockUserFindUnique.mockResolvedValueOnce(storedUser);
    mockBcryptCompare.mockResolvedValueOnce(false);
    const res = mockRes();
    await login({ body: { email: 'alice@example.com', password: { bad: true } } } as Request, res as unknown as Response);
    expect(mockBcryptCompare).toHaveBeenCalledWith('', storedUser.password);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ success: false, error: 'Invalid email or password' });
  });

  it('returns 401 for unknown user', async () => {
    mockUserFindUnique.mockResolvedValueOnce(null);
    mockBcryptCompare.mockResolvedValueOnce(false);
    const res = mockRes();
    await login({ body: { email: 'missing@example.com', password: 'password123' } } as Request, res as unknown as Response);
    expect(mockBcryptCompare).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ success: false, error: 'Invalid email or password' });
  });

  it('returns 500 on DB error', async () => {
    mockUserFindUnique.mockRejectedValueOnce(new Error('db down'));
    const res = mockRes();
    await login({ body: { email: 'alice@example.com', password: 'password123' } } as Request, res as unknown as Response);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Login failed' });
  });
});

describe('authController.getProfile', () => {
  it('returns 404 when user is not found', async () => {
    mockUserFindUnique.mockResolvedValueOnce(null);
    const res = mockRes();
    await getProfile(authReq({}), res as unknown as Response);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ success: false, error: 'User not found' });
  });

  it('returns 500 on DB error', async () => {
    mockUserFindUnique.mockRejectedValueOnce(new Error('db down'));
    const res = mockRes();
    await getProfile(authReq({}), res as unknown as Response);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Failed to get profile' });
  });

  it('returns profile data with aliasCount', async () => {
    mockUserFindUnique.mockResolvedValueOnce(storedUser);
    const res = mockRes();
    await getProfile(authReq({}), res as unknown as Response);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: {
        id: storedUser.id,
        email: 'alice@example.com',
        name: storedUser.name,
        isAdmin: false,
        emailVerified: true,
        maxAliases: storedUser.maxAliases,
        aliasCount: 2,
        createdAt: storedUser.createdAt,
      },
    });
  });
});

describe('authController.updateProfile', () => {
  it('returns 400 for invalid name', async () => {
    for (const body of [{ name: 123 }, { name: 'a'.repeat(101) }]) {
      const res = mockRes();
      await updateProfile(authReq(body), res as unknown as Response);
      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({ success: false });
    }
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it('returns 500 on DB error', async () => {
    mockUserUpdate.mockRejectedValueOnce(new Error('db down'));
    const res = mockRes();
    await updateProfile(authReq({ name: 'Bob' }), res as unknown as Response);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Failed to update profile' });
  });

  it('normalizes trimmed name and returns updated profile', async () => {
    mockUserUpdate.mockResolvedValueOnce({ ...storedUser, name: 'Bob' });
    const res = mockRes();
    await updateProfile(authReq({ name: '  Bob  ' }), res as unknown as Response);
    expect(mockUserUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { name: 'Bob' } }));
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, message: 'Profile updated successfully' });
  });
});

describe('authController.changePassword', () => {
  it('returns 400 when newPassword is missing or shorter than 8 chars', async () => {
    for (const body of [{}, { newPassword: 'short' }]) {
      const res = mockRes();
      await changePassword(authReq(body), res as unknown as Response);
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ success: false, error: 'New password must be at least 8 characters' });
    }
  });

  it('returns 404 when user does not exist', async () => {
    mockUserFindUnique.mockResolvedValueOnce(null);
    const res = mockRes();
    await changePassword(authReq({ newPassword: 'newpassword123' }), res as unknown as Response);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ success: false, error: 'User not found' });
  });

  it('returns 400 when user has password and currentPassword is missing', async () => {
    mockUserFindUnique.mockResolvedValueOnce(storedUser);
    const res = mockRes();
    await changePassword(authReq({ newPassword: 'newpassword123' }), res as unknown as Response);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ success: false, error: 'Current password is required' });
  });

  it('returns 401 when currentPassword is incorrect', async () => {
    mockUserFindUnique.mockResolvedValueOnce(storedUser);
    mockBcryptCompare.mockResolvedValueOnce(false);
    const res = mockRes();
    await changePassword(
      authReq({ currentPassword: 'wrong', newPassword: 'newpassword123' }),
      res as unknown as Response
    );
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ success: false, error: 'Current password is incorrect' });
  });

  it('allows passwordless user to set password without currentPassword', async () => {
    mockUserFindUnique.mockResolvedValueOnce({ ...storedUser, password: null });
    mockUserUpdate.mockResolvedValueOnce({ id: 'user-1', tokenVersion: 2 });
    const res = mockRes();
    await changePassword(authReq({ newPassword: 'newpassword123' }), res as unknown as Response);
    expect(mockBcryptCompare).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { password: 'new-hash', tokenVersion: { increment: 1 } },
      select: { id: true, tokenVersion: true },
    });
    expect(mockGenerateToken).toHaveBeenCalledWith({ id: 'user-1', tokenVersion: 2 });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: { token: 'jwt-token' },
      message: 'Password set successfully',
    });
  });

  it('returns 500 on DB error', async () => {
    mockUserFindUnique.mockRejectedValueOnce(new Error('db down'));
    const res = mockRes();
    await changePassword(
      authReq({ currentPassword: 'old', newPassword: 'newpassword123' }),
      res as unknown as Response
    );
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Failed to change password' });
  });
});

describe('authController.deleteAccount', () => {
  it('returns 404 when user does not exist', async () => {
    mockUserFindUnique.mockResolvedValueOnce(null);
    const res = mockRes();
    await deleteAccount(authReq({ password: 'password123' }), res as unknown as Response);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ success: false, error: 'User not found' });
  });

  it('returns 400 when password is missing or non-string for password user', async () => {
    for (const body of [{}, { password: 123 }]) {
      mockUserFindUnique.mockResolvedValueOnce(storedUser);
      const res = mockRes();
      await deleteAccount(authReq(body), res as unknown as Response);
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ success: false, error: 'Password is required to delete account' });
    }
  });

  it('returns 401 when password is incorrect', async () => {
    mockUserFindUnique.mockResolvedValueOnce(storedUser);
    mockBcryptCompare.mockResolvedValueOnce(false);
    const res = mockRes();
    await deleteAccount(authReq({ password: 'wrong' }), res as unknown as Response);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ success: false, error: 'Password is incorrect' });
  });

  it('returns 400 when passwordless user confirmEmail mismatches or is missing', async () => {
    for (const body of [{}, { confirmEmail: 'wrong@example.com' }]) {
      mockUserFindUnique.mockResolvedValueOnce({ ...storedUser, password: null });
      const res = mockRes();
      await deleteAccount(authReq(body), res as unknown as Response);
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({
        success: false,
        error: 'Please confirm by entering your email address',
      });
    }
  });

  it('deletes passwordless user, decrements domain aliasCount, and invalidates caches (ignoring cache failures)', async () => {
    mockUserFindUnique.mockResolvedValueOnce({ ...storedUser, password: null });

    const tx = {
      alias: {
        findMany: jest.fn<AnyMock>().mockResolvedValue([
          { id: 'a1', fullAddress: 'a1@example.com', domainId: 'dom-1' },
          { id: 'a2', fullAddress: 'a2@example.com', domainId: 'dom-1' },
          { id: 'a3', fullAddress: 'a3@example.com', domainId: 'dom-2' },
        ]),
        deleteMany: jest.fn<AnyMock>().mockResolvedValue({ count: 3 }),
      },
      domain: {
        update: jest.fn<AnyMock>().mockResolvedValue({}),
      },
      user: {
        delete: jest.fn<AnyMock>().mockResolvedValue({}),
      },
    };
    mockTransaction.mockImplementationOnce(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx));
    mockInvalidateAliasCache
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('redis down'))
      .mockResolvedValueOnce(undefined);
    mockInvalidateDomainsCache.mockRejectedValueOnce(new Error('redis down'));

    const res = mockRes();
    await deleteAccount(authReq({ confirmEmail: 'ALICE@EXAMPLE.COM' }), res as unknown as Response);

    expect(tx.alias.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
    expect(tx.domain.update).toHaveBeenCalledWith({
      where: { id: 'dom-1' },
      data: { aliasCount: { decrement: 2 } },
    });
    expect(tx.domain.update).toHaveBeenCalledWith({
      where: { id: 'dom-2' },
      data: { aliasCount: { decrement: 1 } },
    });
    expect(tx.user.delete).toHaveBeenCalledWith({ where: { id: 'user-1' } });
    expect(mockInvalidateAliasCache).toHaveBeenCalledTimes(3);
    expect(mockInvalidateDomainsCache).toHaveBeenCalledTimes(1);
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ success: true, message: 'Account deleted successfully' });
  });

  it('returns 500 on DB error', async () => {
    mockUserFindUnique.mockRejectedValueOnce(new Error('db down'));
    const res = mockRes();
    await deleteAccount(authReq({ password: 'password123' }), res as unknown as Response);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Failed to delete account' });
  });
});
