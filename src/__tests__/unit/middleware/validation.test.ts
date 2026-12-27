/**
 * Validation middleware unit tests
 */

import { describe, it, expect } from '@jest/globals';
import type { Request } from 'express';
import { validationResult, ValidationChain } from 'express-validator';
import {
  validateSignup,
  validateLogin,
  validateChangePassword,
} from '../../../middleware/validation';

async function runValidation(chains: ValidationChain[], body: Record<string, unknown>) {
  const req = { body } as unknown as Request;
  for (const chain of chains) {
    await chain.run(req);
  }
  const result = validationResult(req);
  return { req, errors: result.array(), isValid: result.isEmpty() };
}

describe('validateSignup', () => {
  it('accepts valid payload and trims/lowercases email and trims name', async () => {
    const { req, isValid } = await runValidation(validateSignup, {
      email: '  Alice@Example.COM  ',
      password: 'Password1',
      name: '  Alice  ',
    });

    expect(isValid).toBe(true);
    expect(req.body.email).toBe('alice@example.com');
    expect(req.body.name).toBe('Alice');
  });

  it('rejects invalid email', async () => {
    const { isValid, errors } = await runValidation(validateSignup, {
      email: 'not-an-email',
      password: 'Password1',
    });

    expect(isValid).toBe(false);
    expect(errors[0].msg).toBe('Please provide a valid email address');
  });

  it.each([
    ['short', 'Ab1cdef', 'Password must be at least 8 characters long'],
    ['no uppercase', 'password1', 'Password must contain at least one uppercase letter, one lowercase letter, and one number'],
    ['no lowercase', 'PASSWORD1', 'Password must contain at least one uppercase letter, one lowercase letter, and one number'],
    ['no digit', 'Password!', 'Password must contain at least one uppercase letter, one lowercase letter, and one number'],
  ])('rejects password with %s', async (_label, password, expectedMsg) => {
    const { isValid, errors } = await runValidation(validateSignup, {
      email: 'user@example.com',
      password,
    });

    expect(isValid).toBe(false);
    expect(errors.map((e) => e.msg)).toContain(expectedMsg);
  });

  it('enforces optional name bounds (1..100 after trim)', async () => {
    const omitted = await runValidation(validateSignup, {
      email: 'user@example.com',
      password: 'Password1',
    });
    expect(omitted.isValid).toBe(true);

    const minOk = await runValidation(validateSignup, {
      email: 'user@example.com',
      password: 'Password1',
      name: 'A',
    });
    expect(minOk.isValid).toBe(true);

    const maxOk = await runValidation(validateSignup, {
      email: 'user@example.com',
      password: 'Password1',
      name: 'x'.repeat(100),
    });
    expect(maxOk.isValid).toBe(true);

    for (const badName of ['   ', 'x'.repeat(101)]) {
      const res = await runValidation(validateSignup, {
        email: 'user@example.com',
        password: 'Password1',
        name: badName,
      });
      expect(res.isValid).toBe(false);
      expect(res.errors[0].msg).toBe('Name must be between 1 and 100 characters');
    }
  });
});

describe('validateLogin', () => {
  it('normalizes email and accepts non-empty password', async () => {
    const { req, isValid } = await runValidation(validateLogin, {
      email: '  Bob@Example.COM ',
      password: 'any',
    });

    expect(isValid).toBe(true);
    expect(req.body.email).toBe('bob@example.com');
  });

  it('rejects invalid email and empty password', async () => {
    const { isValid, errors } = await runValidation(validateLogin, {
      email: 'bad',
      password: '',
    });

    expect(isValid).toBe(false);
    expect(errors.map((e) => e.msg)).toEqual([
      'Please provide a valid email address',
      'Password is required',
    ]);
  });
});

describe('validateChangePassword', () => {
  it('accepts valid currentPassword and compliant newPassword', async () => {
    const { isValid } = await runValidation(validateChangePassword, {
      currentPassword: 'old',
      newPassword: 'NewPassword1',
    });

    expect(isValid).toBe(true);
  });

  it('rejects empty currentPassword and weak newPassword', async () => {
    const { isValid, errors } = await runValidation(validateChangePassword, {
      currentPassword: '',
      newPassword: 'short',
    });

    expect(isValid).toBe(false);
    const msgs = errors.map((e) => e.msg);
    expect(msgs).toContain('Current password is required');
    expect(msgs).toContain('New password must be at least 8 characters long');
    expect(msgs).toContain(
      'New password must contain at least one uppercase letter, one lowercase letter, and one number'
    );
  });
});
