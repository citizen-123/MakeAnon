/**
 * Helper Utilities Unit Tests
 *
 * Tests for all helper functions used across the application
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import {
  generateAlias,
  generateSecureToken,
  generateManagementToken,
  generateReplyPrefix,
  getEmailDomains,
  getDefaultDomain,
  createFullAliasEmail,
  isValidEmail,
  isValidCustomAlias,
  parseEmailAddress,
  getBaseUrl,
  createManagementUrl,
  createVerificationUrl,
  parseExpiresInDays,
  parsePagination,
  getBody,
  validateOptionalText,
  calculateExpiresAt,
  isDisposableEmail
} from '../../../utils/helpers';

describe('Helper Utilities', () => {
  // Store original env values
  const originalEnv = { ...process.env };

  beforeEach(() => {
    // Set test environment
    process.env.EMAIL_DOMAINS = 'test.example.com,alias.test.com';
    process.env.BASE_URL = 'https://test.example.com';
    process.env.PORT = '3000';
    process.env.ALIAS_LENGTH = '8';
    process.env.MIN_CUSTOM_ALIAS_LENGTH = '4';
  });

  afterEach(() => {
    // Restore original env
    process.env = { ...originalEnv };
  });

  describe('generateAlias', () => {
    it('should generate an alias of default length (8)', () => {
      const alias = generateAlias();
      expect(alias).toHaveLength(8);
    });

    it('should generate an alias of custom length', () => {
      const alias = generateAlias(12);
      expect(alias).toHaveLength(12);
    });

    it('should only contain valid characters (lowercase alphanumeric)', () => {
      const alias = generateAlias();
      expect(/^[a-z0-9]+$/.test(alias)).toBe(true);
    });

    it('should not contain confusing characters (l, 1, 0)', () => {
      // Generate many aliases to check
      // Note: 'o' is kept in the alphabet because aliases are always lowercase,
      // so there is no O/0 confusion (uppercase O is never generated)
      for (let i = 0; i < 100; i++) {
        const alias = generateAlias(20);
        expect(alias).not.toMatch(/[l10]/);
      }
    });

    it('should generate unique aliases', () => {
      const aliases = new Set<string>();
      for (let i = 0; i < 1000; i++) {
        aliases.add(generateAlias());
      }
      expect(aliases.size).toBe(1000);
    });

    it('should respect ALIAS_LENGTH environment variable', () => {
      process.env.ALIAS_LENGTH = '10';
      const alias = generateAlias();
      expect(alias).toHaveLength(10);
    });
  });

  describe('generateSecureToken', () => {
    it('should generate a 64-character hex string by default (32 bytes)', () => {
      const token = generateSecureToken();
      expect(token).toHaveLength(64);
      expect(/^[a-f0-9]+$/.test(token)).toBe(true);
    });

    it('should generate tokens of custom length', () => {
      const token = generateSecureToken(16);
      expect(token).toHaveLength(32); // 16 bytes = 32 hex chars
    });

    it('should generate unique tokens', () => {
      const tokens = new Set<string>();
      for (let i = 0; i < 100; i++) {
        tokens.add(generateSecureToken());
      }
      expect(tokens.size).toBe(100);
    });
  });

  describe('generateManagementToken', () => {
    it('should generate a 48-character hex string (24 bytes)', () => {
      const token = generateManagementToken();
      expect(token).toHaveLength(48);
      expect(/^[a-f0-9]+$/.test(token)).toBe(true);
    });
  });

  describe('generateReplyPrefix', () => {
    it('should generate a 21-character string starting with r', () => {
      const prefix = generateReplyPrefix();
      expect(prefix).toHaveLength(21);
      expect(prefix.startsWith('r')).toBe(true);
    });

    it('should only contain valid characters after r', () => {
      const prefix = generateReplyPrefix();
      expect(/^r[a-z0-9]+$/.test(prefix)).toBe(true);
    });

    it('should generate unique prefixes', () => {
      const prefixes = new Set<string>();
      for (let i = 0; i < 100; i++) {
        prefixes.add(generateReplyPrefix());
      }
      expect(prefixes.size).toBe(100);
    });
  });

  describe('getEmailDomains', () => {
    it('should return configured domains', () => {
      const domains = getEmailDomains();
      expect(domains).toEqual(['test.example.com', 'alias.test.com']);
    });

    it('should return default domain if not configured', () => {
      delete process.env.EMAIL_DOMAINS;
      const domains = getEmailDomains();
      expect(domains).toEqual(['mask.example.com']);
    });

    it('should normalize domains to lowercase', () => {
      process.env.EMAIL_DOMAINS = 'TEST.Example.COM';
      const domains = getEmailDomains();
      expect(domains).toEqual(['test.example.com']);
    });

    it('should trim whitespace from domains', () => {
      process.env.EMAIL_DOMAINS = '  test.com  ,  alias.com  ';
      const domains = getEmailDomains();
      expect(domains).toEqual(['test.com', 'alias.com']);
    });
  });

  describe('getDefaultDomain', () => {
    it('should return the first configured domain', () => {
      const domain = getDefaultDomain();
      expect(domain).toBe('test.example.com');
    });
  });

  describe('createFullAliasEmail', () => {
    it('should create full email with default domain', () => {
      const email = createFullAliasEmail('myalias');
      expect(email).toBe('myalias@test.example.com');
    });

    it('should create full email with specified domain', () => {
      const email = createFullAliasEmail('myalias', 'alias.test.com');
      expect(email).toBe('myalias@alias.test.com');
    });

    it('should lowercase the alias', () => {
      const email = createFullAliasEmail('MyAlias');
      expect(email).toBe('myalias@test.example.com');
    });
  });

  describe('isValidEmail', () => {
    it('should return true for valid emails', () => {
      expect(isValidEmail('user@example.com')).toBe(true);
      expect(isValidEmail('user.name@example.com')).toBe(true);
      expect(isValidEmail('user+tag@example.com')).toBe(true);
      expect(isValidEmail('user@subdomain.example.com')).toBe(true);
    });

    it('should return false for invalid emails', () => {
      expect(isValidEmail('not-an-email')).toBe(false);
      expect(isValidEmail('@example.com')).toBe(false);
      expect(isValidEmail('user@')).toBe(false);
      expect(isValidEmail('user@.com')).toBe(false);
      expect(isValidEmail('')).toBe(false);
    });
  });

  describe('isValidEmail hardening', () => {
    it('should reject header/recipient injection characters', () => {
      expect(isValidEmail('a<b@example.com')).toBe(false);
      expect(isValidEmail('a>b@example.com')).toBe(false);
      expect(isValidEmail('"a"@example.com')).toBe(false);
      expect(isValidEmail('a@example.com,b@example.com')).toBe(false);
      expect(isValidEmail('a@example.com\r\nBcc: x@y.com')).toBe(false);
      expect(isValidEmail('a b@example.com')).toBe(false);
      expect(isValidEmail('a\tb@example.com')).toBe(false);
    });

    it('should reject non-strings and overlong values', () => {
      expect(isValidEmail({ not: '' } as unknown as string)).toBe(false);
      expect(isValidEmail(undefined as unknown as string)).toBe(false);
      expect(isValidEmail('a'.repeat(250) + '@example.com')).toBe(false);
    });
  });

  describe('reserved local parts', () => {
    it('should reject reserved names case-insensitively', () => {
      for (const name of ['admin', 'ADMIN', 'postmaster', 'Abuse', 'no-reply', 'mailer-daemon', 'ssl-admin', 'webmaster', 'help', 'info']) {
        expect(isValidCustomAlias(name)).toBe(false);
      }
    });

    it('should only match exactly', () => {
      expect(isValidCustomAlias('admin2')).toBe(true);
      expect(isValidCustomAlias('myhelp')).toBe(true);
    });

    it('should still reject the r prefix in any case', () => {
      expect(isValidCustomAlias('Ralias')).toBe(false);
    });

    it('should reject non-strings', () => {
      expect(isValidCustomAlias(['admin'] as unknown as string)).toBe(false);
    });
  });

  describe('parseExpiresInDays', () => {
    it('should accept null/undefined and integers in range', () => {
      expect(parseExpiresInDays(undefined)).toEqual({ valid: true, days: null });
      expect(parseExpiresInDays(null)).toEqual({ valid: true, days: null });
      expect(parseExpiresInDays(1)).toEqual({ valid: true, days: 1 });
      expect(parseExpiresInDays(365)).toEqual({ valid: true, days: 365 });
    });

    it('should reject strings, fractions and out-of-range values', () => {
      for (const v of ['7', 1.5, 0, -1, 366, 1e9, NaN, {}, true]) {
        expect(parseExpiresInDays(v).valid).toBe(false);
      }
    });
  });

  describe('getBody', () => {
    it('returns plain object bodies and {} for missing, null, primitive, or array bodies', () => {
      expect(getBody({ body: { a: 1 } })).toEqual({ a: 1 });
      expect(getBody({})).toEqual({});
      expect(getBody({ body: null })).toEqual({});
      expect(getBody({ body: 'str' })).toEqual({});
      expect(getBody({ body: ['a'] })).toEqual({});
    });
  });

  describe('parsePagination', () => {
    it('should clamp and fall back on NaN', () => {
      expect(parsePagination('abc', 'xyz')).toEqual({ page: 1, limit: 20, skip: 0 });
      expect(parsePagination('0', '0')).toEqual({ page: 1, limit: 1, skip: 0 });
      expect(parsePagination('3', '100000')).toEqual({ page: 3, limit: 100, skip: 200 });
      expect(parsePagination(undefined, undefined, 50)).toEqual({ page: 1, limit: 50, skip: 0 });
    });
  });

  describe('validateOptionalText', () => {
    it('should validate type and length', () => {
      expect(validateOptionalText(undefined, 'label', 5)).toBeNull();
      expect(validateOptionalText(null, 'label', 5)).toBeNull();
      expect(validateOptionalText('abc', 'label', 5)).toBeNull();
      expect(validateOptionalText('abcdef', 'label', 5)).not.toBeNull();
      expect(validateOptionalText({ a: 1 }, 'label', 5)).not.toBeNull();
    });
  });

  describe('isValidCustomAlias', () => {
    it('should return true for valid custom aliases', () => {
      expect(isValidCustomAlias('myalias')).toBe(true);
      expect(isValidCustomAlias('my-alias')).toBe(true);
      expect(isValidCustomAlias('my_alias')).toBe(true);
      expect(isValidCustomAlias('my.alias')).toBe(true);
      expect(isValidCustomAlias('alias123')).toBe(true);
    });

    it('should return false for aliases starting with r (reserved)', () => {
      expect(isValidCustomAlias('ralias')).toBe(false);
    });

    it('should return false for too short aliases', () => {
      expect(isValidCustomAlias('abc')).toBe(false); // Less than MIN_CUSTOM_ALIAS_LENGTH (4)
    });

    it('should return false for too long aliases', () => {
      expect(isValidCustomAlias('a'.repeat(33))).toBe(false); // More than 32 chars
    });

    it('should return false for aliases with invalid characters', () => {
      expect(isValidCustomAlias('my alias')).toBe(false); // Space
      expect(isValidCustomAlias('my@alias')).toBe(false); // @
      expect(isValidCustomAlias('my#alias')).toBe(false); // #
    });

    it('should return false for aliases with consecutive special chars', () => {
      expect(isValidCustomAlias('my--alias')).toBe(false);
      expect(isValidCustomAlias('my..alias')).toBe(false);
      expect(isValidCustomAlias('my.-alias')).toBe(false);
    });
  });

  describe('parseEmailAddress', () => {
    it('should parse simple email addresses', () => {
      const result = parseEmailAddress('user@example.com');
      expect(result).toEqual({ name: null, email: 'user@example.com' });
    });

    it('should parse email with display name', () => {
      const result = parseEmailAddress('John Doe <john@example.com>');
      expect(result).toEqual({ name: 'John Doe', email: 'john@example.com' });
    });

    it('should parse quoted display name', () => {
      const result = parseEmailAddress('"John Doe" <john@example.com>');
      expect(result).toEqual({ name: 'John Doe', email: 'john@example.com' });
    });

    it('should normalize email to lowercase', () => {
      const result = parseEmailAddress('User@EXAMPLE.COM');
      expect(result.email).toBe('user@example.com');
    });

    it('should trim whitespace', () => {
      const result = parseEmailAddress('  user@example.com  ');
      expect(result.email).toBe('user@example.com');
    });
  });

  describe('URL helpers', () => {
    describe('getBaseUrl', () => {
      it('should return BASE_URL if set', () => {
        expect(getBaseUrl()).toBe('https://test.example.com');
      });

      it('should return localhost URL if BASE_URL not set', () => {
        delete process.env.BASE_URL;
        expect(getBaseUrl()).toBe('http://localhost:3000');
      });
    });

    describe('createManagementUrl', () => {
      it('should create management URL with token', () => {
        const url = createManagementUrl('abc123');
        expect(url).toBe('https://test.example.com/#manage?token=abc123');
      });
    });

    describe('createVerificationUrl', () => {
      it('should create verification URL with token', () => {
        const url = createVerificationUrl('xyz789');
        expect(url).toBe('https://test.example.com/api/v1/verify/xyz789');
      });
    });
  });

  describe('Date/Time helpers', () => {
    describe('calculateExpiresAt', () => {
      it('should calculate future date correctly', () => {
        const now = new Date();
        const expiresAt = calculateExpiresAt(7);

        const diff = expiresAt.getTime() - now.getTime();
        const daysDiff = diff / (1000 * 60 * 60 * 24);

        expect(Math.round(daysDiff)).toBe(7);
      });

      it('should handle 0 days', () => {
        const now = new Date();
        const expiresAt = calculateExpiresAt(0);

        expect(expiresAt.getDate()).toBe(now.getDate());
      });
    });
  });

  describe('isDisposableEmail', () => {
    it('should return true for known disposable domains', () => {
      expect(isDisposableEmail('user@tempmail.com')).toBe(true);
      expect(isDisposableEmail('user@mailinator.com')).toBe(true);
      expect(isDisposableEmail('user@guerrillamail.com')).toBe(true);
    });

    it('should return false for regular domains', () => {
      expect(isDisposableEmail('user@gmail.com')).toBe(false);
      expect(isDisposableEmail('user@company.com')).toBe(false);
      expect(isDisposableEmail('user@outlook.com')).toBe(false);
    });

    it('should be case-insensitive', () => {
      expect(isDisposableEmail('user@TEMPMAIL.COM')).toBe(true);
    });

    it('should handle invalid email format', () => {
      expect(isDisposableEmail('not-an-email')).toBe(false);
    });
  });
});
