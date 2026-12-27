/**
 * End-to-End test suite against the live isolated makeanon-dev Docker stack:
 * real Express API, real PostgreSQL, real Redis, real inbound SMTP, and Mailpit.
 *
 * Run via:
 *   npm run dev:up && npm run test:e2e
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import nodemailer from 'nodemailer';
import { Pool } from 'pg';

const API_BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3100';
const SMTP_HOST = process.env.E2E_SMTP_HOST || '127.0.0.1';
const SMTP_PORT = parseInt(process.env.E2E_SMTP_PORT || '2526', 10);
const MAILPIT_URL = process.env.E2E_MAILPIT_URL || 'http://127.0.0.1:8025';
const DEV_DB_URL =
  process.env.E2E_DATABASE_URL ||
  'postgresql://makeanon_dev:dev_only_password@127.0.0.1:5433/makeanon_dev';

jest.setTimeout(60000);

interface MailpitMessageSummary {
  ID: string;
  Subject: string;
  To: { Address: string }[];
  From: { Address: string };
  Attachments: number;
}

interface MailpitMessageDetail {
  ID: string;
  Subject: string;
  Text: string;
  HTML: string;
  ReplyTo: { Address: string }[];
  Attachments: { PartID: string; FileName: string; ContentType: string; Size: number }[];
}

async function clearMailpit(): Promise<void> {
  const res = await fetch(`${MAILPIT_URL}/api/v1/messages`, { method: 'DELETE' });
  expect(res.ok).toBe(true);
}

async function waitForMail(
  predicate: (m: MailpitMessageSummary) => boolean,
  timeoutMs = 10000
): Promise<MailpitMessageDetail> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT_URL}/api/v1/messages`);
    const body = (await res.json()) as { messages?: MailpitMessageSummary[] };
    const hit = (body.messages || []).find(predicate);
    if (hit) {
      const detailRes = await fetch(`${MAILPIT_URL}/api/v1/message/${hit.ID}`);
      return (await detailRes.json()) as MailpitMessageDetail;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Timed out waiting for expected email in Mailpit');
}

async function listMailpit(): Promise<MailpitMessageSummary[]> {
  const res = await fetch(`${MAILPIT_URL}/api/v1/messages`);
  const body = (await res.json()) as { messages?: MailpitMessageSummary[] };
  return body.messages || [];
}

async function apiJson(path: string, init?: RequestInit) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON response (e.g. redirect/HTML)
  }
  return { status: res.status, headers: res.headers, json, text };
}

describe('E2E live stack (makeanon-dev)', () => {
  let pool: Pool;
  let smtpClient: nodemailer.Transporter;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DEV_DB_URL });
    smtpClient = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: false,
      tls: { rejectUnauthorized: false },
    });

    // Verify the dev stack is reachable before running tests
    const health = await apiJson('/api/v1/health');
    if (health.status !== 200) {
      throw new Error(`Dev stack not healthy at ${API_BASE}/api/v1/health (status ${health.status})`);
    }
  });

  beforeEach(async () => {
    await clearMailpit();
  });

  afterAll(async () => {
    smtpClient.close();
    await pool.end();
  });

  it('serves healthy status, populated Swagger docs, SPA assets, and strict CORS with PATCH', async () => {
    const health = await apiJson('/api/v1/health');
    expect(health.status).toBe(200);
    expect(health.json).toMatchObject({
      success: true,
      status: 'healthy',
      checks: { database: true, redis: true },
    });

    const docs = await apiJson('/api/docs.json');
    expect(docs.status).toBe(200);
    expect(Object.keys((docs.json?.paths as Record<string, unknown>) || {}).length).toBeGreaterThanOrEqual(9);

    const spa = await fetch(`${API_BASE}/`);
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('MakeAnon');

    const corsOk = await fetch(`${API_BASE}/api/v1/domains`, {
      method: 'OPTIONS',
      headers: { Origin: API_BASE, 'Access-Control-Request-Method': 'PATCH' },
    });
    expect(corsOk.headers.get('access-control-allow-origin')).toBe(API_BASE);
    expect(corsOk.headers.get('access-control-allow-methods')).toContain('PATCH');
  });

  it('public alias E2E: create -> encrypt at rest -> verify -> forward SMTP with PDF attachment -> block/unblock wildcard -> delete', async () => {
    const unique = `e2e${Date.now()}`;
    const destEmail = `${unique}@inbox.local`;

    // 1. Create public alias
    const created = await apiJson('/api/v1/alias', {
      method: 'POST',
      body: JSON.stringify({ destinationEmail: destEmail, customAlias: unique, label: 'E2E Shop' }),
    });
    expect(created.status).toBe(201);
    const data = created.json!.data as { id: string; fullAddress: string; managementToken: string };
    expect(data.fullAddress).toBe(`${unique}@dev.makeanon.local`);

    // 2. Verify destination is encrypted at rest in PostgreSQL
    const dbRow = await pool.query(
      'SELECT "destinationEmail", "isEncrypted" FROM aliases WHERE id = $1',
      [data.id]
    );
    expect(dbRow.rows[0].isEncrypted).toBe(true);
    expect(dbRow.rows[0].destinationEmail).not.toContain(destEmail);

    // 3. Receive real verification email in Mailpit and follow verification link
    const verifyMail = await waitForMail((m) => m.To.some((t) => t.Address === destEmail));
    const linkMatch = verifyMail.Text.match(/http:\/\/127\.0\.0\.1:3100\/api\/v1\/verify\/([a-f0-9]+)/i);
    expect(linkMatch).not.toBeNull();

    const verifyRes = await fetch(linkMatch![0], { redirect: 'manual' });
    expect([200, 302]).toContain(verifyRes.status);

    // Management link email arrives after verification
    await waitForMail((m) => m.Subject.includes('management link') && m.Subject.includes(data.fullAddress));
    await clearMailpit();

    // 4. Reject replyEnabled=true on manage endpoint
    const badReply = await apiJson(`/api/v1/manage/${data.managementToken}`, {
      method: 'PATCH',
      body: JSON.stringify({ replyEnabled: true }),
    });
    expect(badReply.status).toBe(400);

    // 5. Send real inbound SMTP email WITH a PDF attachment
    const pdfPayload = Buffer.from('%PDF-1.4 e2e-attachment-bytes');
    await smtpClient.sendMail({
      from: 'billing@vendor.local',
      to: data.fullAddress,
      subject: 'Your E2E Invoice',
      text: 'Attached is your invoice.',
      attachments: [{ filename: 'invoice.pdf', content: pdfPayload, contentType: 'application/pdf' }],
    });

    const forwarded = await waitForMail(
      (m) => m.To.some((t) => t.Address === destEmail) && m.Subject.includes('Your E2E Invoice')
    );
    expect(forwarded.Subject).toContain(`[via ${data.fullAddress}]`);
    expect(forwarded.ReplyTo.map((r) => r.Address)).toContain('billing@vendor.local');
    expect(forwarded.Attachments).toHaveLength(1);
    expect(forwarded.Attachments[0].FileName).toBe('invoice.pdf');

    const attRes = await fetch(
      `${MAILPIT_URL}/api/v1/message/${forwarded.ID}/part/${forwarded.Attachments[0].PartID}`
    );
    expect(Buffer.from(await attRes.arrayBuffer()).toString()).toBe(pdfPayload.toString());

    // 6. Block wildcard sender *@spam.local -> mail is dropped
    const blocked = await apiJson(`/api/v1/manage/${data.managementToken}/block`, {
      method: 'POST',
      body: JSON.stringify({ email: '*@spam.local', isPattern: true }),
    });
    expect(blocked.status).toBe(200);
    const senderId = (blocked.json!.data as { id: string }).id;

    await clearMailpit();
    await smtpClient.sendMail({
      from: 'promo@spam.local',
      to: data.fullAddress,
      subject: 'Blocked Promo',
      text: 'Should not arrive',
    });
    await new Promise((r) => setTimeout(r, 800));
    expect((await listMailpit()).filter((m) => m.Subject.includes('Blocked Promo'))).toHaveLength(0);

    // 7. Unblock sender -> mail is forwarded again
    const unblocked = await apiJson(`/api/v1/manage/${data.managementToken}/block/${senderId}`, {
      method: 'DELETE',
    });
    expect(unblocked.status).toBe(200);

    await smtpClient.sendMail({
      from: 'promo@spam.local',
      to: data.fullAddress,
      subject: 'Unblocked Promo',
      text: 'Now allowed',
    });
    const allowed = await waitForMail((m) => m.Subject.includes('Unblocked Promo'));
    expect(allowed.Text).toContain('Now allowed');

    // 8. Delete alias -> 404 on manage
    const deleted = await apiJson(`/api/v1/manage/${data.managementToken}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect((await apiJson(`/api/v1/manage/${data.managementToken}`)).status).toBe(404);
  });

  it('rejects SMTP reply addresses with 550', async () => {
    await expect(
      smtpClient.sendMail({
        from: 'someone@ext.local',
        to: 'rabcdefghijklmnopqrst@dev.makeanon.local',
        subject: 'Reply attempt',
        text: 'nope',
      })
    ).rejects.toThrow(/550|Replies are not supported/i);
  });

  it('private user lifecycle preserves Gmail dots/+tag, validates profile, and revokes JWT on password change', async () => {
    const email = `alice.${Date.now()}+e2e@gmail.com`;
    const signup = await apiJson('/api/v1/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'Password1', name: 'Alice' }),
    });
    expect(signup.status).toBe(201);
    const token1 = (signup.json!.data as { token: string; user: { email: string } }).token;
    expect((signup.json!.data as { user: { email: string } }).user.email).toBe(email);

    // Bad profile name rejected with 400
    const badProf = await apiJson('/api/v1/auth/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ name: 'x'.repeat(101) }),
    });
    expect(badProf.status).toBe(400);

    // Password change revokes old JWT
    const cp = await apiJson('/api/v1/auth/change-password', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ currentPassword: 'Password1', newPassword: 'Password2' }),
    });
    expect(cp.status).toBe(200);
    const token2 = (cp.json!.data as { token: string }).token;

    const oldAuth = await apiJson('/api/v1/auth/profile', {
      headers: { Authorization: `Bearer ${token1}` },
    });
    expect(oldAuth.status).toBe(401);

    const newAuth = await apiJson('/api/v1/auth/profile', {
      headers: { Authorization: `Bearer ${token2}` },
    });
    expect(newAuth.status).toBe(200);

    // Delete account cleanly
    const del = await apiJson('/api/v1/auth/account', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token2}` },
      body: JSON.stringify({ password: 'Password2' }),
    });
    expect(del.status).toBe(200);
  });
});
