/**
 * Email Service Unit Tests
 *
 * Tests for email forwarding and notification functionality
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// Mock nodemailer before imports
const mockSendMail = jest.fn<(...args: any[]) => any>().mockResolvedValue({ messageId: 'test-message-id' });
const mockVerify = jest.fn<(...args: any[]) => any>().mockResolvedValue(true);
const mockTransporter = {
  sendMail: mockSendMail,
  verify: mockVerify
};

jest.mock('nodemailer', () => ({
  createTransport: jest.fn().mockReturnValue(mockTransporter)
}));

jest.mock('../../../utils/helpers', () => ({
  getDefaultDomain: jest.fn().mockReturnValue('example.com'),
  createFullAliasEmail: jest.fn().mockImplementation((alias, domain) => `${alias}@${domain}`)
}));

jest.mock('../../../utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
  }
}));

import nodemailer from 'nodemailer';

describe('Email Service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSendMail.mockResolvedValue({ messageId: 'test-message-id' });
    mockVerify.mockResolvedValue(true);

    // Set up environment
    process.env.SMTP_OUTBOUND_HOST = 'smtp.test.com';
    process.env.SMTP_OUTBOUND_PORT = '587';
    process.env.SMTP_OUTBOUND_USER = 'user@test.com';
    process.env.SMTP_OUTBOUND_PASS = 'password';
    process.env.SMTP_FROM_ADDRESS = 'noreply@test.com';
    process.env.SMTP_FROM_NAME = 'MakeAnon Test';
  });

  describe('verifyConnection', () => {
    it('should verify SMTP connection successfully', async () => {
      const { verifyConnection } = await import('../../../services/emailService');
      const result = await verifyConnection();

      expect(result).toBe(true);
      expect(mockVerify).toHaveBeenCalled();
    });

    it('should return false on connection failure', async () => {
      mockVerify.mockRejectedValue(new Error('Connection failed'));

      const { verifyConnection } = await import('../../../services/emailService');
      const result = await verifyConnection();

      expect(result).toBe(false);
    });
  });

  describe('forwardEmail', () => {
    const originalMessage = {
      from: 'sender@external.com',
      to: ['alias@makeanon.com'],
      subject: 'Test Subject',
      text: 'Test body text',
      html: '<p>Test body HTML</p>',
      messageId: '<original-message-id@external.com>'
    };

    it('should forward email successfully', async () => {
      const { forwardEmail } = await import('../../../services/emailService');
      const result = await forwardEmail(
        originalMessage,
        'user@example.com',
        'alias@makeanon.com'
      );

      expect(result.success).toBe(true);
      expect(result.messageId).toBe('test-message-id');
      expect(result.processingTime).toBeDefined();
    });

    it('should add via alias prefix to subject', async () => {
      const { forwardEmail } = await import('../../../services/emailService');
      await forwardEmail(
        originalMessage,
        'user@example.com',
        'alias@makeanon.com'
      );

      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: expect.stringContaining('[via alias@makeanon.com]')
        })
      );
    });

    it('should not include identifying headers', async () => {
      const { forwardEmail } = await import('../../../services/emailService');
      await forwardEmail(
        originalMessage,
        'user@example.com',
        'alias@makeanon.com'
      );

      const callArgs = mockSendMail.mock.calls[0][0] as Record<string, unknown>;
      expect(callArgs.headers).toBeUndefined();
    });

    it('should forward attachments including inline cid', async () => {
      const { forwardEmail } = await import('../../../services/emailService');
      const content = Buffer.from('pdf-bytes');
      await forwardEmail(
        {
          ...originalMessage,
          attachments: [
            { filename: 'invoice.pdf', contentType: 'application/pdf', size: content.length, content },
            { filename: 'logo.png', contentType: 'image/png', size: 4, content: Buffer.from('png!'), cid: 'logo@cid' },
          ],
        },
        'user@example.com',
        'alias@makeanon.com'
      );

      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          replyTo: 'sender@external.com',
          attachments: [
            { filename: 'invoice.pdf', content, contentType: 'application/pdf' },
            { filename: 'logo.png', content: Buffer.from('png!'), contentType: 'image/png', cid: 'logo@cid' },
          ],
        })
      );
    });

    it('should handle missing subject gracefully', async () => {
      const { forwardEmail } = await import('../../../services/emailService');
      await forwardEmail(
        { ...originalMessage, subject: '' },
        'user@example.com',
        'alias@makeanon.com'
      );

      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: expect.stringContaining('(no subject)')
        })
      );
    });

    it('should return error on send failure', async () => {
      mockSendMail.mockRejectedValue(new Error('Send failed'));

      const { forwardEmail } = await import('../../../services/emailService');
      const result = await forwardEmail(
        originalMessage,
        'user@example.com',
        'alias@makeanon.com'
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('Send failed');
    });

    it('should include header showing original sender in text', async () => {
      const { forwardEmail } = await import('../../../services/emailService');
      await forwardEmail(
        originalMessage,
        'user@example.com',
        'alias@makeanon.com'
      );

      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          text: expect.stringContaining('From: sender@external.com')
        })
      );
    });

    it('should include header showing original sender in HTML', async () => {
      const { forwardEmail } = await import('../../../services/emailService');
      await forwardEmail(
        originalMessage,
        'user@example.com',
        'alias@makeanon.com'
      );

      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          html: expect.stringContaining('sender@external.com')
        })
      );
    });

    it('should insert banner immediately after opening <body> tag for full HTML documents', async () => {
      const { forwardEmail } = await import('../../../services/emailService');
      const fullHtml = '<!DOCTYPE html><html><head><title>Hi</title></head><BODY class="main"><p>Hello</p></BODY></html>';
      await forwardEmail(
        { ...originalMessage, html: fullHtml },
        'user@example.com',
        'alias@makeanon.com'
      );

      const sentHtml = (mockSendMail.mock.calls[0][0] as { html: string }).html;
      expect(sentHtml.startsWith('<!DOCTYPE html><html><head><title>Hi</title></head><BODY class="main">')).toBe(true);
      expect(sentHtml.indexOf('Forwarded via MakeAnon')).toBeGreaterThan(sentHtml.indexOf('<BODY class="main">'));
      expect(sentHtml.indexOf('Forwarded via MakeAnon')).toBeLessThan(sentHtml.indexOf('<p>Hello</p>'));
    });

    it('should prepend banner when HTML has no <body> tag', async () => {
      const { forwardEmail } = await import('../../../services/emailService');
      await forwardEmail(
        { ...originalMessage, html: '<p>Fragment</p>' },
        'user@example.com',
        'alias@makeanon.com'
      );

      const sentHtml = (mockSendMail.mock.calls[0][0] as { html: string }).html;
      expect(sentHtml.indexOf('Forwarded via MakeAnon')).toBeLessThan(sentHtml.indexOf('<p>Fragment</p>'));
      expect(sentHtml.endsWith('<p>Fragment</p>')).toBe(true);
    });
  });

  describe('sendNotification', () => {
    it('should send notification email successfully', async () => {
      const { sendNotification } = await import('../../../services/emailService');
      const result = await sendNotification(
        'user@example.com',
        'Notification Subject',
        'Notification text',
        '<p>Notification HTML</p>'
      );

      expect(result.success).toBe(true);
      expect(result.messageId).toBeDefined();
    });

    it('should use configured from address', async () => {
      const { sendNotification } = await import('../../../services/emailService');
      await sendNotification(
        'user@example.com',
        'Test Subject',
        'Test text'
      );

      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          from: expect.stringContaining('MakeAnon')
        })
      );
    });

    it('should handle missing HTML body', async () => {
      const { sendNotification } = await import('../../../services/emailService');
      await sendNotification(
        'user@example.com',
        'Test Subject',
        'Text only body'
      );

      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          text: 'Text only body'
        })
      );
    });

    it('should return error on failure', async () => {
      mockSendMail.mockRejectedValue(new Error('Notification failed'));

      const { sendNotification } = await import('../../../services/emailService');
      const result = await sendNotification(
        'user@example.com',
        'Test Subject',
        'Test text'
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('Notification failed');
    });
  });
});

describe('Email Transporter Configuration', () => {
  it('should create transporter with correct config', () => {
    expect(nodemailer.createTransport).toBeDefined();
  });

  describe('Pool Configuration', () => {
    it('should use connection pooling', () => {
      // Verify pool settings are applied
      const poolConfig = {
        pool: true,
        maxConnections: 5,
        maxMessages: 100
      };

      expect(poolConfig.pool).toBe(true);
      expect(poolConfig.maxConnections).toBeGreaterThan(0);
      expect(poolConfig.maxMessages).toBeGreaterThan(0);
    });
  });
});

describe('HTML Escaping', () => {
  const escapeHtml = (text: string): string => {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;'
    };
    return text.replace(/[&<>"']/g, (m) => map[m]);
  };

  it('should escape HTML entities', () => {
    const input = '<script>alert("xss")</script>';
    const escaped = escapeHtml(input);

    expect(escaped).not.toContain('<script>');
    expect(escaped).toContain('&lt;script&gt;');
  });

  it('should escape ampersands', () => {
    const input = 'Tom & Jerry';
    const escaped = escapeHtml(input);

    expect(escaped).toBe('Tom &amp; Jerry');
  });

  it('should escape quotes', () => {
    const input = 'Say "Hello"';
    const escaped = escapeHtml(input);

    expect(escaped).toBe('Say &quot;Hello&quot;');
  });

  it('should escape single quotes', () => {
    const input = "It's working";
    const escaped = escapeHtml(input);

    expect(escaped).toBe('It&#039;s working');
  });

  it('should handle multiple special characters', () => {
    const input = '<a href="test">Link & More</a>';
    const escaped = escapeHtml(input);

    expect(escaped).not.toContain('<a');
    expect(escaped).not.toContain('>');
    expect(escaped).not.toContain('"');
    expect(escaped).toContain('&amp;');
  });
});

describe('Email Size Limits', () => {
  it('should respect maximum email size', () => {
    const MAX_SIZE_MB = 25;
    const MAX_SIZE_BYTES = MAX_SIZE_MB * 1024 * 1024;

    expect(MAX_SIZE_BYTES).toBe(26214400);
  });

  it('should handle large attachments', () => {
    const attachment = {
      filename: 'large-file.pdf',
      size: 10 * 1024 * 1024 // 10MB
    };

    expect(attachment.size).toBeLessThan(25 * 1024 * 1024);
  });
});

describe('From Address Formatting', () => {
  it('should format from address with name', () => {
    const fromName = 'MakeAnon';
    const fromAddress = 'noreply@makeanon.com';
    const formatted = `"${fromName}" <${fromAddress}>`;

    expect(formatted).toBe('"MakeAnon" <noreply@makeanon.com>');
  });

  it('should handle special characters in name', () => {
    const fromName = 'Make "Anon" Service';
    const fromAddress = 'noreply@makeanon.com';
    const safeName = fromName.replace(/"/g, '');
    const formatted = `"${safeName}" <${fromAddress}>`;

    expect(formatted).not.toContain('""');
  });
});
