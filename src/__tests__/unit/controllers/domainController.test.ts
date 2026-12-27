/**
 * Domain controller unit tests
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import type { Request, Response } from 'express';

jest.mock('../../../services/domainService', () => ({
  getActiveDomains: jest.fn(),
  getDomainById: jest.fn(),
  createDomain: jest.fn(),
  updateDomain: jest.fn(),
  deleteDomain: jest.fn(),
  toggleDomainStatus: jest.fn(),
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

import {
  getActiveDomains,
  getDomainById,
  createDomain,
  updateDomain,
  deleteDomain,
  toggleDomainStatus,
} from '../../../services/domainService';
import {
  listDomains,
  getDomain,
  createDomainHandler,
  updateDomainHandler,
  deleteDomainHandler,
  toggleDomainHandler,
} from '../../../controllers/domainController';
import { AuthenticatedRequest } from '../../../types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockGetActive = getActiveDomains as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockGetById = getDomainById as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockCreate = createDomain as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockUpdate = updateDomain as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockDelete = deleteDomain as unknown as jest.Mock<(...args: any[]) => any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockToggle = toggleDomainStatus as unknown as jest.Mock<(...args: any[]) => any>;

const sampleDomain = { id: 'dom-1', domain: 'example.com', isActive: true, isPublic: true };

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

describe('domainController public handlers', () => {
  beforeEach(() => jest.clearAllMocks());

  it('listDomains returns active domains and handles errors with 500', async () => {
    mockGetActive.mockResolvedValueOnce([sampleDomain]);
    const okRes = mockRes();
    await listDomains({} as Request, okRes as unknown as Response);
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body).toEqual({ success: true, data: [sampleDomain] });

    mockGetActive.mockRejectedValueOnce(new Error('db fail'));
    const errRes = mockRes();
    await listDomains({} as Request, errRes as unknown as Response);
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body).toEqual({ success: false, error: 'Failed to get domains' });
  });

  it('getDomain scopes to active+public, returns 404 when missing, and 500 on error', async () => {
    mockGetById.mockResolvedValueOnce(sampleDomain);
    const okRes = mockRes();
    await getDomain({ params: { id: 'dom-1' } } as unknown as Request, okRes as unknown as Response);
    expect(mockGetById).toHaveBeenCalledWith('dom-1', { activeOnly: true, publicOnly: true });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body).toEqual({ success: true, data: sampleDomain });

    mockGetById.mockResolvedValueOnce(null);
    const nfRes = mockRes();
    await getDomain({ params: { id: 'missing' } } as unknown as Request, nfRes as unknown as Response);
    expect(nfRes.statusCode).toBe(404);
    expect(nfRes.body).toEqual({ success: false, error: 'Domain not found' });

    mockGetById.mockRejectedValueOnce(new Error('boom'));
    const errRes = mockRes();
    await getDomain({ params: { id: 'dom-1' } } as unknown as Request, errRes as unknown as Response);
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body).toEqual({ success: false, error: 'Failed to get domain' });
  });
});

describe('domainController admin handlers', () => {
  beforeEach(() => jest.clearAllMocks());

  it('createDomainHandler handles 400 validation/duplicate, 201 success, and 500 error', async () => {
    for (const body of [{}, { domain: 42 }]) {
      const res = mockRes();
      await createDomainHandler({ body } as AuthenticatedRequest, res as unknown as Response);
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ success: false, error: 'Domain name is required' });
    }
    expect(mockCreate).not.toHaveBeenCalled();

    mockCreate.mockResolvedValueOnce(null);
    const dupRes = mockRes();
    await createDomainHandler(
      { body: { domain: 'example.com' } } as AuthenticatedRequest,
      dupRes as unknown as Response
    );
    expect(dupRes.statusCode).toBe(400);
    expect(dupRes.body).toEqual({
      success: false,
      error: 'Failed to create domain. It may already exist.',
    });

    mockCreate.mockResolvedValueOnce(sampleDomain);
    const okRes = mockRes();
    await createDomainHandler(
      { body: { domain: 'example.com', description: 'Main', isDefault: true, isPublic: true } } as AuthenticatedRequest,
      okRes as unknown as Response
    );
    expect(mockCreate).toHaveBeenCalledWith({
      domain: 'example.com',
      description: 'Main',
      isDefault: true,
      isPublic: true,
    });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.body).toEqual({
      success: true,
      data: sampleDomain,
      message: 'Domain created successfully',
    });

    mockCreate.mockRejectedValueOnce(new Error('boom'));
    const errRes = mockRes();
    await createDomainHandler(
      { body: { domain: 'example.com' } } as AuthenticatedRequest,
      errRes as unknown as Response
    );
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body).toEqual({ success: false, error: 'Failed to create domain' });
  });

  it('updateDomainHandler handles 200, 404, and 500', async () => {
    mockUpdate.mockResolvedValueOnce({ ...sampleDomain, description: 'Updated' });
    const okRes = mockRes();
    await updateDomainHandler(
      { params: { id: 'dom-1' }, body: { description: 'Updated', isDefault: false, isPublic: true } } as unknown as AuthenticatedRequest,
      okRes as unknown as Response
    );
    expect(mockUpdate).toHaveBeenCalledWith('dom-1', {
      description: 'Updated',
      isDefault: false,
      isPublic: true,
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body).toEqual({
      success: true,
      data: { ...sampleDomain, description: 'Updated' },
      message: 'Domain updated successfully',
    });

    mockUpdate.mockResolvedValueOnce(null);
    const nfRes = mockRes();
    await updateDomainHandler(
      { params: { id: 'missing' }, body: {} } as unknown as AuthenticatedRequest,
      nfRes as unknown as Response
    );
    expect(nfRes.statusCode).toBe(404);
    expect(nfRes.body).toEqual({ success: false, error: 'Domain not found' });

    mockUpdate.mockRejectedValueOnce(new Error('boom'));
    const errRes = mockRes();
    await updateDomainHandler(
      { params: { id: 'dom-1' }, body: {} } as unknown as AuthenticatedRequest,
      errRes as unknown as Response
    );
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body).toEqual({ success: false, error: 'Failed to update domain' });
  });

  it('deleteDomainHandler handles 200, 400, and 500', async () => {
    mockDelete.mockResolvedValueOnce(true);
    const okRes = mockRes();
    await deleteDomainHandler(
      { params: { id: 'dom-1' } } as unknown as AuthenticatedRequest,
      okRes as unknown as Response
    );
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body).toEqual({ success: true, message: 'Domain deleted successfully' });

    mockDelete.mockResolvedValueOnce(false);
    const badRes = mockRes();
    await deleteDomainHandler(
      { params: { id: 'dom-1' } } as unknown as AuthenticatedRequest,
      badRes as unknown as Response
    );
    expect(badRes.statusCode).toBe(400);
    expect(badRes.body).toEqual({
      success: false,
      error: 'Failed to delete domain. It may have aliases or not exist.',
    });

    mockDelete.mockRejectedValueOnce(new Error('boom'));
    const errRes = mockRes();
    await deleteDomainHandler(
      { params: { id: 'dom-1' } } as unknown as AuthenticatedRequest,
      errRes as unknown as Response
    );
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body).toEqual({ success: false, error: 'Failed to delete domain' });
  });

  it('toggleDomainHandler handles 200, 404, and 500', async () => {
    mockToggle.mockResolvedValueOnce({ ...sampleDomain, isActive: false });
    const okRes = mockRes();
    await toggleDomainHandler(
      { params: { id: 'dom-1' } } as unknown as AuthenticatedRequest,
      okRes as unknown as Response
    );
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body).toEqual({
      success: true,
      data: { ...sampleDomain, isActive: false },
      message: 'Domain status toggled successfully',
    });

    mockToggle.mockResolvedValueOnce(null);
    const nfRes = mockRes();
    await toggleDomainHandler(
      { params: { id: 'missing' } } as unknown as AuthenticatedRequest,
      nfRes as unknown as Response
    );
    expect(nfRes.statusCode).toBe(404);
    expect(nfRes.body).toEqual({ success: false, error: 'Domain not found' });

    mockToggle.mockRejectedValueOnce(new Error('boom'));
    const errRes = mockRes();
    await toggleDomainHandler(
      { params: { id: 'dom-1' } } as unknown as AuthenticatedRequest,
      errRes as unknown as Response
    );
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body).toEqual({ success: false, error: 'Failed to toggle domain' });
  });
});
