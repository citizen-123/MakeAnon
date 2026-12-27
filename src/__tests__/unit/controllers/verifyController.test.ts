/**
 * Verify controller unit tests
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import type { Request, Response } from 'express';

jest.mock('../../../services/database', () => ({
  __esModule: true,
  default: {
    alias: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
  },
}));

jest.mock('../../../services/verificationService', () => ({
  verifyToken: jest.fn(),
  sendManagementLinkEmail: jest.fn(),
  sendAliasVerificationEmail: jest.fn(),
}));

jest.mock('../../../services/redis', () => ({
  invalidateAliasCache: jest.fn(),
}));

jest.mock('../../../utils/encryption', () => ({
  hashEmail: jest.fn((e: string) => `hash:${e}`),
  decryptStoredEmail: jest.fn(() => 'dest@example.com'),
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
import {
  verifyToken,
  sendManagementLinkEmail,
  sendAliasVerificationEmail,
} from '../../../services/verificationService';
import { invalidateAliasCache } from '../../../services/redis';
import { hashEmail, decryptStoredEmail } from '../../../utils/encryption';
import logger from '../../../utils/logger';
import {
  verifyAliasEmail,
  resendVerification,
  resendManagementLink,
} from '../../../controllers/verifyController';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockFindUnique = prisma.alias.findUnique as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockFindFirst = prisma.alias.findFirst as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockUpdate = prisma.alias.update as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockVerifyToken = verifyToken as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockSendMgmt = sendManagementLinkEmail as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockSendVerify = sendAliasVerificationEmail as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockInvalidateCache = invalidateAliasCache as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockHashEmail = hashEmail as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockDecrypt = decryptStoredEmail as unknown as jest.Mock<(...args: any[]) => any>;

const baseAlias = {
  id: 'alias-1',
  fullAddress: 'abc@test.example.com',
  destinationEmail: 'ciphertext',
  destinationIv: 'iv',
  destinationSalt: 'salt',
  destinationAuthTag: 'tag',
  destinationHash: 'hash:dest@example.com',
  isEncrypted: true,
  isPrivate: false,
  managementToken: 'mgmt/tok+1',
};

function mockRes() {
  return {
    statusCode: 200,
    body: undefined as unknown,
    redirectedTo: undefined as string | undefined,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
    redirect(url: string) {
      this.redirectedTo = url;
      return this;
    },
  };
}

describe('verifyAliasEmail', () => {
  const originalBaseUrl = process.env.BASE_URL;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.BASE_URL = 'https://app.example.com';
    mockVerifyToken.mockResolvedValue({
      success: true,
      email: 'hash:dest@example.com',
      metadata: { aliasId: 'alias-1' },
    });
    mockFindUnique.mockResolvedValue({ ...baseAlias });
    mockUpdate.mockResolvedValue({ ...baseAlias, emailVerified: true, isActive: true });
    mockInvalidateCache.mockResolvedValue(undefined);
    mockSendMgmt.mockResolvedValue(true);
    mockDecrypt.mockReturnValue('dest@example.com');
  });

  afterEach(() => {
    process.env.BASE_URL = originalBaseUrl;
  });

  it('returns 400 when token verification fails', async () => {
    mockVerifyToken.mockResolvedValue({ success: false, error: 'Token expired' });
    const res = mockRes();

    await verifyAliasEmail({ params: { token: 'bad' } } as unknown as Request, res as unknown as Response);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ success: false, error: 'Token expired' });
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it('returns 400 for legacy tokens without string aliasId metadata', async () => {
    mockVerifyToken.mockResolvedValue({ success: true, email: 'hash:dest@example.com', metadata: {} });
    const res = mockRes();

    await verifyAliasEmail({ params: { token: 'legacy' } } as unknown as Request, res as unknown as Response);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      success: false,
      error: 'This verification link is no longer valid. Please request a new one.',
    });
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it('returns 404 when alias is missing or destination hash does not match', async () => {
    for (const [alias, tokenEmail] of [
      [null, 'hash:dest@example.com'],
      [{ ...baseAlias }, undefined],
      [{ ...baseAlias, destinationHash: 'hash:other@example.com' }, 'hash:dest@example.com'],
    ] as const) {
      mockFindUnique.mockResolvedValue(alias);
      mockVerifyToken.mockResolvedValue({
        success: true,
        email: tokenEmail,
        metadata: { aliasId: 'alias-1' },
      });
      const res = mockRes();

      await verifyAliasEmail({ params: { token: 'tok' } } as unknown as Request, res as unknown as Response);

      expect(res.statusCode).toBe(404);
      expect(res.body).toEqual({ success: false, error: 'Alias not found' });
      expect(mockUpdate).not.toHaveBeenCalled();
    }
  });

  it('verifies private alias (no managementToken) and redirects when BASE_URL is set', async () => {
    mockFindUnique.mockResolvedValue({ ...baseAlias, managementToken: null, isPrivate: true });
    const res = mockRes();

    await verifyAliasEmail({ params: { token: 'tok' } } as unknown as Request, res as unknown as Response);

    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: 'alias-1' },
      data: { emailVerified: true, isActive: true, disabledAt: null },
    });
    expect(mockInvalidateCache).toHaveBeenCalledWith('abc@test.example.com');
    expect(mockSendMgmt).not.toHaveBeenCalled();
    expect(res.redirectedTo).toBe('https://app.example.com/?verified=true');
  });

  it('verifies private alias and returns JSON when BASE_URL is unset', async () => {
    delete process.env.BASE_URL;
    mockFindUnique.mockResolvedValue({ ...baseAlias, managementToken: null, isPrivate: true });
    const res = mockRes();

    await verifyAliasEmail({ params: { token: 'tok' } } as unknown as Request, res as unknown as Response);

    expect(res.redirectedTo).toBeUndefined();
    expect(res.body).toEqual({
      success: true,
      message: 'Email verified successfully! Your alias is now active.',
      data: { alias: 'abc@test.example.com' },
    });
  });

  it('verifies public alias, sends management link, and redirects with encoded token', async () => {
    const res = mockRes();

    await verifyAliasEmail({ params: { token: 'tok' } } as unknown as Request, res as unknown as Response);

    expect(mockSendMgmt).toHaveBeenCalledWith(
      'dest@example.com',
      'abc@test.example.com',
      'https://app.example.com/#manage?token=mgmt%2Ftok%2B1'
    );
    expect(res.redirectedTo).toBe(
      'https://app.example.com/#manage?token=mgmt%2Ftok%2B1&verified=true'
    );
  });

  it('verifies public alias and returns JSON with managementUrl when BASE_URL is unset', async () => {
    delete process.env.BASE_URL;
    const res = mockRes();

    await verifyAliasEmail({ params: { token: 'tok' } } as unknown as Request, res as unknown as Response);

    expect(res.redirectedTo).toBeUndefined();
    expect(res.body).toEqual({
      success: true,
      message: 'Email verified successfully! Your alias is now active.',
      data: {
        alias: 'abc@test.example.com',
        managementUrl: 'http://localhost:3000/#manage?token=mgmt%2Ftok%2B1',
      },
    });
  });

  it('still completes verification redirect when management mailer throws', async () => {
    mockSendMgmt.mockRejectedValue(new Error('SMTP down'));
    const res = mockRes();

    await verifyAliasEmail({ params: { token: 'tok' } } as unknown as Request, res as unknown as Response);

    expect(logger.error).toHaveBeenCalledWith(
      'Failed to send management link after verification:',
      expect.any(Error)
    );
    expect(res.redirectedTo).toBe(
      'https://app.example.com/#manage?token=mgmt%2Ftok%2B1&verified=true'
    );
  });

  it('returns 500 on unexpected DB error', async () => {
    mockFindUnique.mockRejectedValue(new Error('db boom'));
    const res = mockRes();

    await verifyAliasEmail({ params: { token: 'tok' } } as unknown as Request, res as unknown as Response);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Verification failed' });
  });
});

describe('resendVerification', () => {
  const genericResponse = {
    success: true,
    message: 'If a matching unverified alias exists, a verification email has been sent.',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockHashEmail.mockImplementation((e: string) => `hash:${e}`);
    mockDecrypt.mockReturnValue('dest@example.com');
    mockSendVerify.mockResolvedValue(true);
  });

  it('returns 400 when neither aliasId nor email is provided', async () => {
    const res = mockRes();
    await resendVerification({ body: {} } as Request, res as unknown as Response);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ success: false, error: 'Please provide alias ID or email' });
  });

  it.each([
    { aliasId: '' },
    { aliasId: 123 },
    { aliasId: 'a'.repeat(65) },
    { email: 'not-an-email' },
  ])('returns 400 for invalid input %j', async (body) => {
    const res = mockRes();
    await resendVerification({ body } as Request, res as unknown as Response);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ success: false, error: 'Invalid alias ID or email' });
  });

  it('returns identical 200 body regardless of alias existence, send result, or DB error', async () => {
    mockFindFirst.mockResolvedValueOnce(null);
    const missingRes = mockRes();
    await resendVerification({ body: { email: 'USER@Example.com' } } as Request, missingRes as unknown as Response);
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { destinationHash: 'hash:user@example.com', emailVerified: false },
    });
    expect(missingRes.statusCode).toBe(200);
    expect(missingRes.body).toEqual(genericResponse);
    expect(mockSendVerify).not.toHaveBeenCalled();

    mockFindFirst.mockResolvedValueOnce({ ...baseAlias });
    mockSendVerify.mockResolvedValueOnce(false);
    const sendFailRes = mockRes();
    await resendVerification({ body: { aliasId: 'alias-1' } } as Request, sendFailRes as unknown as Response);
    expect(mockSendVerify).toHaveBeenCalledWith('dest@example.com', 'abc@test.example.com', 'alias-1');
    expect(logger.warn).toHaveBeenCalled();
    expect(sendFailRes.statusCode).toBe(200);
    expect(sendFailRes.body).toEqual(genericResponse);

    mockFindFirst.mockRejectedValueOnce(new Error('db down'));
    const errRes = mockRes();
    await resendVerification({ body: { aliasId: 'alias-1' } } as Request, errRes as unknown as Response);
    expect(errRes.statusCode).toBe(200);
    expect(errRes.body).toEqual(genericResponse);
  });
});

describe('resendManagementLink', () => {
  const genericResponse = {
    success: true,
    message: 'If the alias exists, a management link has been sent to the destination email.',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.BASE_URL = 'https://app.example.com';
    mockHashEmail.mockImplementation((e: string) => `hash:${e}`);
    mockDecrypt.mockReturnValue('dest@example.com');
    mockSendMgmt.mockResolvedValue(true);
  });

  it.each([
    {},
    { aliasAddress: 'a@b.com' },
    { destinationEmail: 'dest@example.com' },
    { aliasAddress: 'a@b.com', destinationEmail: 'invalid' },
  ])('returns 400 for invalid payload %j', async (body) => {
    const res = mockRes();
    await resendManagementLink({ body } as Request, res as unknown as Response);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      success: false,
      error: 'Please provide both alias address and destination email',
    });
  });

  it('sends management link for matching public alias and keeps response non-enumerating', async () => {
    mockFindFirst.mockResolvedValueOnce({ ...baseAlias });
    const okRes = mockRes();
    await resendManagementLink(
      { body: { aliasAddress: 'ABC@TEST.EXAMPLE.COM', destinationEmail: 'DEST@Example.com' } } as Request,
      okRes as unknown as Response
    );
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: {
        fullAddress: 'abc@test.example.com',
        destinationHash: 'hash:dest@example.com',
        isPrivate: false,
      },
    });
    expect(mockSendMgmt).toHaveBeenCalledWith(
      'dest@example.com',
      'abc@test.example.com',
      'https://app.example.com/#manage?token=mgmt%2Ftok%2B1'
    );
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body).toEqual(genericResponse);

    mockFindFirst.mockResolvedValueOnce(null);
    const missingRes = mockRes();
    await resendManagementLink(
      { body: { aliasAddress: 'nope@test.example.com', destinationEmail: 'dest@example.com' } } as Request,
      missingRes as unknown as Response
    );
    expect(missingRes.statusCode).toBe(200);
    expect(missingRes.body).toEqual(genericResponse);

    mockFindFirst.mockResolvedValueOnce({ ...baseAlias });
    mockSendMgmt.mockRejectedValueOnce(new Error('SMTP error'));
    const mailErrRes = mockRes();
    await resendManagementLink(
      { body: { aliasAddress: 'abc@test.example.com', destinationEmail: 'dest@example.com' } } as Request,
      mailErrRes as unknown as Response
    );
    expect(mailErrRes.statusCode).toBe(200);
    expect(mailErrRes.body).toEqual(genericResponse);
  });

  it('returns 500 on unexpected DB error', async () => {
    mockFindFirst.mockRejectedValue(new Error('db fail'));
    const res = mockRes();
    await resendManagementLink(
      { body: { aliasAddress: 'abc@test.example.com', destinationEmail: 'dest@example.com' } } as Request,
      res as unknown as Response
    );
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Failed to process request' });
  });
});
