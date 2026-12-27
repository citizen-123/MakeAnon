/**
 * SMTP server TLS reloading, callback wiring, and lifecycle unit tests.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, jest } from '@jest/globals';
import { Readable } from 'stream';
import fs from 'fs';
import os from 'os';
import path from 'path';
import tls from 'tls';
import { execSync } from 'child_process';

process.env.MIN_PROCESSING_MS = '0';

let capturedOptions: Record<string, any> = {};
const eventHandlers: Record<string, (...args: any[]) => void> = {};

const mockServer = {
  listen: jest.fn((_port: number, _host: string, cb?: () => void) => {
    cb?.();
  }),
  on: jest.fn((event: string, handler: (...args: any[]) => void) => {
    eventHandlers[event] = handler;
  }),
  close: jest.fn((cb?: () => void) => {
    cb?.();
  }),
  updateSecureContext: jest.fn(),
};

jest.mock('smtp-server', () => ({
  __esModule: true,
  SMTPServer: jest.fn().mockImplementation((options: any) => {
    capturedOptions = options;
    return mockServer;
  }),
}));

const mockPrisma = {
  alias: { findFirst: jest.fn<(...args: any[]) => any>(), update: jest.fn<(...args: any[]) => any>() },
  emailLog: { create: jest.fn<(...args: any[]) => any>() },
};
jest.mock('../../../services/database', () => ({ __esModule: true, default: mockPrisma }));

const mockGetAllActiveDomainNames = jest.fn<() => Promise<string[]>>();
jest.mock('../../../services/domainService', () => ({
  __esModule: true,
  getAllActiveDomainNames: () => mockGetAllActiveDomainNames(),
}));

const mockForwardEmail = jest.fn<(...args: any[]) => any>();
jest.mock('../../../services/emailService', () => {
  const actual = jest.requireActual('../../../services/emailService') as Record<string, unknown>;
  return { __esModule: true, ...actual, forwardEmail: (...args: unknown[]) => mockForwardEmail(...args) };
});

jest.mock('../../../services/redis', () => ({
  __esModule: true,
  checkRateLimit: jest.fn(async () => ({ allowed: true, remaining: 1, resetAt: new Date() })),
  getCachedAlias: jest.fn(async () => null),
  cacheAlias: jest.fn(async () => undefined),
  isDeliveryRecorded: jest.fn(async () => false),
  recordDelivery: jest.fn(async () => true),
}));

jest.mock('../../../utils/encryption', () => ({
  __esModule: true,
  decryptStoredEmail: jest.fn(() => 'owner@private.example'),
}));

jest.mock('../../../utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import {
  loadTlsCredentials,
  refreshTlsCredentials,
  startSmtpServer,
  stopSmtpServer,
  SmtpResponseError,
} from '../../../services/smtpServer';
import logger from '../../../utils/logger';

function makeStream(raw: string, sizeExceeded = false) {
  const stream = Readable.from([Buffer.from(raw)]) as Readable & { sizeExceeded: boolean; byteLength: number };
  stream.sizeExceeded = sizeExceeded;
  stream.byteLength = raw.length;
  return stream as any;
}

function makeMessage(body = 'Hello') {
  return [
    'From: Sender <sender@example.org>',
    'To: abc123@test.example.com',
    'Subject: Wiring',
    'Message-ID: <wiring-1@example.org>',
    '',
    body,
    '',
  ].join('\r\n');
}

function makeSession(rcpts = ['abc123@test.example.com']) {
  return {
    envelope: {
      mailFrom: { address: 'sender@example.org', args: false },
      rcptTo: rcpts.map((address) => ({ address, args: false })),
    },
  } as any;
}

function makeAlias() {
  return {
    id: 'alias-1',
    alias: 'abc123',
    fullAddress: 'abc123@test.example.com',
    destinationEmail: 'ct',
    destinationIv: 'iv',
    destinationSalt: 'salt',
    destinationAuthTag: 'tag',
    isEncrypted: true,
    emailVerified: true,
    isActive: true,
    isPrivate: false,
    replyEnabled: false,
    replyPrefix: null,
    userId: null,
    domainId: 'dom-1',
    expiresAt: null,
    user: null,
    blockedSenders: [],
  };
}

describe('TLS credential loading and reloading', () => {
  let dir: string;
  let keyPath: string;
  let certPath: string;
  let key2Path: string;
  let cert2Path: string;
  const origKey = process.env.SMTP_TLS_KEY_PATH;
  const origCert = process.env.SMTP_TLS_CERT_PATH;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smtp-wiring-tls-'));
    keyPath = path.join(dir, 'key1.pem');
    certPath = path.join(dir, 'cert1.pem');
    key2Path = path.join(dir, 'key2.pem');
    cert2Path = path.join(dir, 'cert2.pem');
    execSync(
      `openssl req -x509 -newkey rsa:2048 -nodes -keyout ${keyPath} -out ${certPath} -days 1 -subj /CN=one`,
      { stdio: 'ignore' }
    );
    execSync(
      `openssl req -x509 -newkey rsa:2048 -nodes -keyout ${key2Path} -out ${cert2Path} -days 1 -subj /CN=two`,
      { stdio: 'ignore' }
    );
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (origKey === undefined) delete process.env.SMTP_TLS_KEY_PATH;
    else process.env.SMTP_TLS_KEY_PATH = origKey;
    if (origCert === undefined) delete process.env.SMTP_TLS_CERT_PATH;
    else process.env.SMTP_TLS_CERT_PATH = origCert;
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('loadTlsCredentials returns null when env vars are unset or only one is set', () => {
    delete process.env.SMTP_TLS_KEY_PATH;
    delete process.env.SMTP_TLS_CERT_PATH;
    expect(loadTlsCredentials()).toBeNull();

    process.env.SMTP_TLS_KEY_PATH = keyPath;
    expect(loadTlsCredentials()).toBeNull();
  });

  it('loadTlsCredentials returns null and warns without throwing on invalid or unreadable files', () => {
    process.env.SMTP_TLS_KEY_PATH = path.join(dir, 'missing.key');
    process.env.SMTP_TLS_CERT_PATH = path.join(dir, 'missing.crt');
    expect(loadTlsCredentials()).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Unable to load SMTP TLS certificate:'));

    const bad = path.join(dir, 'bad.pem');
    fs.writeFileSync(bad, 'garbage');
    process.env.SMTP_TLS_KEY_PATH = bad;
    process.env.SMTP_TLS_CERT_PATH = bad;
    expect(loadTlsCredentials()).toBeNull();
  });

  it('loadTlsCredentials stringifies non-Error failures without throwing', () => {
    process.env.SMTP_TLS_KEY_PATH = keyPath;
    process.env.SMTP_TLS_CERT_PATH = certPath;
    jest.spyOn(tls, 'createSecureContext').mockImplementationOnce(() => {
      throw 'bad context';
    });
    expect(loadTlsCredentials()).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith('Unable to load SMTP TLS certificate: bad context');
  });

  it('refreshTlsCredentials keeps current when no new credentials can be loaded', () => {
    delete process.env.SMTP_TLS_KEY_PATH;
    delete process.env.SMTP_TLS_CERT_PATH;
    const current = { key: Buffer.from('k'), cert: Buffer.from('c') };
    const server = { updateSecureContext: jest.fn() };

    expect(refreshTlsCredentials(server as any, current)).toBe(current);
    expect(refreshTlsCredentials(server as any, null)).toBeNull();
    expect(server.updateSecureContext).not.toHaveBeenCalled();
  });

  it('refreshTlsCredentials skips updateSecureContext when key/cert are unchanged', () => {
    process.env.SMTP_TLS_KEY_PATH = keyPath;
    process.env.SMTP_TLS_CERT_PATH = certPath;
    const current = loadTlsCredentials()!;
    const server = { updateSecureContext: jest.fn() };

    expect(refreshTlsCredentials(server as any, current)).toBe(current);
    expect(server.updateSecureContext).not.toHaveBeenCalled();
  });

  it('refreshTlsCredentials calls updateSecureContext when key/cert change or current is null', () => {
    process.env.SMTP_TLS_KEY_PATH = keyPath;
    process.env.SMTP_TLS_CERT_PATH = certPath;
    const initial = loadTlsCredentials()!;
    const server = { updateSecureContext: jest.fn() };

    process.env.SMTP_TLS_KEY_PATH = key2Path;
    process.env.SMTP_TLS_CERT_PATH = cert2Path;
    const updated = refreshTlsCredentials(server as any, initial);
    expect(server.updateSecureContext).toHaveBeenCalledTimes(1);
    expect(updated).not.toBe(initial);
    expect(logger.info).toHaveBeenCalledWith('SMTP TLS certificate reloaded');

    const fromNull = refreshTlsCredentials(server as any, null);
    expect(server.updateSecureContext).toHaveBeenCalledTimes(2);
    expect(fromNull).not.toBeNull();
  });

  it('refreshTlsCredentials returns current and warns when updateSecureContext throws', () => {
    process.env.SMTP_TLS_KEY_PATH = key2Path;
    process.env.SMTP_TLS_CERT_PATH = cert2Path;
    const current = { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
    const server = {
      updateSecureContext: jest
        .fn()
        .mockImplementationOnce(() => {
          throw new Error('tls boom');
        })
        .mockImplementationOnce(() => {
          throw 'string boom';
        }),
    };

    expect(refreshTlsCredentials(server as any, current)).toBe(current);
    expect(logger.warn).toHaveBeenCalledWith('Failed to update SMTP TLS context: tls boom');

    expect(refreshTlsCredentials(server as any, current)).toBe(current);
    expect(logger.warn).toHaveBeenCalledWith('Failed to update SMTP TLS context: string boom');
  });
});

describe('startSmtpServer callback wiring and stopSmtpServer', () => {
  let dir: string;
  let keyPath: string;
  let certPath: string;
  const origKey = process.env.SMTP_TLS_KEY_PATH;
  const origCert = process.env.SMTP_TLS_CERT_PATH;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smtp-wiring-srv-'));
    keyPath = path.join(dir, 'key.pem');
    certPath = path.join(dir, 'cert.pem');
    execSync(
      `openssl req -x509 -newkey rsa:2048 -nodes -keyout ${keyPath} -out ${certPath} -days 1 -subj /CN=srv`,
      { stdio: 'ignore' }
    );
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (origKey === undefined) delete process.env.SMTP_TLS_KEY_PATH;
    else process.env.SMTP_TLS_KEY_PATH = origKey;
    if (origCert === undefined) delete process.env.SMTP_TLS_CERT_PATH;
    else process.env.SMTP_TLS_CERT_PATH = origCert;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    capturedOptions = {};
    for (const k of Object.keys(eventHandlers)) delete eventHandlers[k];
    delete process.env.SMTP_TLS_KEY_PATH;
    delete process.env.SMTP_TLS_CERT_PATH;
    mockGetAllActiveDomainNames.mockResolvedValue(['test.example.com']);
    mockPrisma.alias.findFirst.mockResolvedValue(makeAlias());
    mockPrisma.alias.update.mockResolvedValue({});
    mockPrisma.emailLog.create.mockResolvedValue({});
    mockForwardEmail.mockResolvedValue({ success: true, messageId: 'm-1' });
  });

  afterEach(async () => {
    jest.useRealTimers();
    await stopSmtpServer();
  });

  it('stopSmtpServer resolves cleanly before any server is started', async () => {
    await expect(stopSmtpServer()).resolves.toBeUndefined();
    expect(mockServer.close).not.toHaveBeenCalled();
  });

  it('warns when TLS env vars are unset and wires onConnect, onClose, and error event', () => {
    startSmtpServer();

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('STARTTLS will use the built-in self-signed certificate'));
    expect(capturedOptions.key).toBeUndefined();
    expect(capturedOptions.cert).toBeUndefined();

    const connectCb = jest.fn();
    eventHandlers.error?.(new Error('socket fail'));
    capturedOptions.onConnect({}, connectCb);
    capturedOptions.onClose({});

    expect(logger.error).toHaveBeenCalledWith('SMTP server error:', expect.any(Error));
    expect(logger.debug).toHaveBeenCalledWith('SMTP connection opened');
    expect(connectCb).toHaveBeenCalledWith();
    expect(logger.debug).toHaveBeenCalledWith('SMTP connection closed');
  });

  it('onRcptTo handles valid recipients, SmtpResponseError, and generic errors as 451', async () => {
    startSmtpServer();

    const okCb = jest.fn();
    capturedOptions.onRcptTo({ address: 'abc123@test.example.com' }, {}, okCb);
    await new Promise((r) => setImmediate(r));
    expect(okCb).toHaveBeenCalledWith();

    const rejectCb = jest.fn();
    capturedOptions.onRcptTo({ address: 'abc123@unknown.example' }, {}, rejectCb);
    await new Promise((r) => setImmediate(r));
    expect(rejectCb).toHaveBeenCalledWith(expect.any(SmtpResponseError));
    expect((rejectCb.mock.calls[0][0] as SmtpResponseError).responseCode).toBe(550);

    mockGetAllActiveDomainNames.mockRejectedValueOnce(new Error('db down'));
    const tempCb = jest.fn();
    capturedOptions.onRcptTo({ address: 'abc123@test.example.com' }, {}, tempCb);
    await new Promise((r) => setImmediate(r));
    const err = tempCb.mock.calls[0][0] as SmtpResponseError;
    expect(err).toBeInstanceOf(SmtpResponseError);
    expect(err.responseCode).toBe(451);
    expect(err.message).toBe('4.3.0 Temporary recipient lookup failure, try again later');
  });

  it('onData handles success, SmtpResponseError, and generic errors as 451', async () => {
    startSmtpServer();

    const callOnData = (stream: any) =>
      new Promise<unknown[]>((resolve) => {
        capturedOptions.onData(stream, makeSession(), (...args: unknown[]) => resolve(args));
      });

    expect(await callOnData(makeStream(makeMessage()))).toEqual([]);

    const [bigErr] = (await callOnData(makeStream(makeMessage(), true))) as [SmtpResponseError];
    expect(bigErr).toBeInstanceOf(SmtpResponseError);
    expect(bigErr.responseCode).toBe(552);

    // Force a non-SmtpResponseError rejection out of processEmail to exercise onData's fallback
    mockPrisma.alias.findFirst.mockRejectedValueOnce(new Error('boom'));
    (logger.error as jest.Mock).mockImplementationOnce(() => {
      throw new Error('logger boom');
    });
    const [genericErr] = (await callOnData(makeStream(makeMessage()))) as [SmtpResponseError];
    expect(genericErr).toBeInstanceOf(SmtpResponseError);
    expect(genericErr.responseCode).toBe(451);
    expect(genericErr.message).toBe('4.3.0 Temporary processing failure, try again later');
  });

  it('schedules and clears the TLS reload timer and loads key/cert when configured', async () => {
    jest.useFakeTimers();
    const clearSpy = jest.spyOn(global, 'clearTimeout');
    process.env.SMTP_TLS_KEY_PATH = keyPath;
    process.env.SMTP_TLS_CERT_PATH = certPath;

    startSmtpServer();
    expect(capturedOptions.key.equals(fs.readFileSync(keyPath))).toBe(true);
    expect(capturedOptions.cert.equals(fs.readFileSync(certPath))).toBe(true);

    // Fire the 12h TLS reload timer once; unchanged certs skip updateSecureContext
    jest.advanceTimersByTime(12 * 60 * 60 * 1000);
    expect(mockServer.updateSecureContext).not.toHaveBeenCalled();

    await stopSmtpServer();
    expect(clearSpy).toHaveBeenCalled();
    expect(mockServer.close).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('SMTP server stopped');
  });
});
