/**
 * Consumer E2E test suite against the live isolated makeanon-dev Docker stack:
 * real Express API, real PostgreSQL, real Redis, and Mailpit.
 *
 * Covers consumer flows not already tested in stack.e2e.test.ts.
 *
 * Run via:
 *   npm run dev:up && npm run test:e2e
 */

import { describe, it, expect, beforeAll, jest } from '@jest/globals';

const API_BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3100';
const MAILPIT_URL = process.env.E2E_MAILPIT_URL || 'http://127.0.0.1:8025';

jest.setTimeout(60000);

interface MailpitMessageSummary {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}

interface MailpitMessageDetail {
  ID: string;
  Text: string;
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

function authHeader(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

describe('E2E consumer flows (makeanon-dev)', () => {
  beforeAll(async () => {
    // Verify the dev stack is reachable before running tests
    const health = await apiJson('/api/v1/health');
    if (health.status !== 200) {
      throw new Error(`Dev stack not healthy at ${API_BASE}/api/v1/health (status ${health.status})`);
    }
  });

  it('account lifecycle: signup -> profile -> private alias -> filter/update/toggle -> non-admin 403 -> change password -> delete', async () => {
    const unique = Date.now();
    const email = `consumer.${unique}@inbox.local`;
    const customAlias = `priv${unique}`;

    // 1. Signup
    const signup = await apiJson('/api/v1/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'Password1', name: 'Consumer' }),
    });
    expect(signup.status).toBe(201);
    const token1 = (signup.json!.data as { token: string }).token;

    // 2. Get profile
    const profile = await apiJson('/api/v1/auth/profile', {
      headers: authHeader(token1),
    });
    expect(profile.status).toBe(200);
    expect(profile.json!.data).toMatchObject({ email, name: 'Consumer', isAdmin: false });

    // 3. Non-admin access to admin route returns 403 error envelope
    const adminForbidden = await apiJson('/api/v1/admin/stats', {
      headers: authHeader(token1),
    });
    expect(adminForbidden.status).toBe(403);
    expect(adminForbidden.json).toMatchObject({ success: false });
    expect(typeof adminForbidden.json?.error).toBe('string');

    // 4. Create private alias
    const created = await apiJson('/api/v1/aliases', {
      method: 'POST',
      headers: authHeader(token1),
      body: JSON.stringify({ customAlias, label: 'Initial Label' }),
    });
    expect(created.status).toBe(201);
    const alias = created.json!.data as { id: string; fullAddress: string; isActive: boolean };
    expect(alias.fullAddress).toBe(`${customAlias}@dev.makeanon.local`);

    // If verification is required on the stack, follow the real Mailpit verification link so the alias activates
    if (!alias.isActive) {
      const verifyMail = await waitForMail(
        (m) => m.To.some((t) => t.Address === email) && m.Subject.toLowerCase().includes('verify')
      );
      const linkMatch = verifyMail.Text.match(/http:\/\/127\.0\.0\.1:3100\/api\/v1\/verify\/([a-f0-9]+)/i);
      expect(linkMatch).not.toBeNull();
      const verifyRes = await fetch(linkMatch![0], { redirect: 'manual' });
      expect([200, 302]).toContain(verifyRes.status);
    }

    // 5. List/filter ?active=true and reject invalid ?active=yes with 400
    const activeList = await apiJson('/api/v1/aliases?active=true', {
      headers: authHeader(token1),
    });
    expect(activeList.status).toBe(200);
    const activeItems = (activeList.json!.data as { items: { id: string; isActive: boolean }[] }).items;
    expect(activeItems.some((a) => a.id === alias.id && a.isActive)).toBe(true);

    const badFilter = await apiJson('/api/v1/aliases?active=yes', {
      headers: authHeader(token1),
    });
    expect(badFilter.status).toBe(400);
    expect(badFilter.json).toMatchObject({ success: false, error: 'active must be true or false' });

    // 6. Update label/description and toggle active status
    const updated = await apiJson(`/api/v1/aliases/${alias.id}`, {
      method: 'PATCH',
      headers: authHeader(token1),
      body: JSON.stringify({ label: 'Updated Label', description: 'Consumer E2E' }),
    });
    expect(updated.status).toBe(200);
    expect(updated.json!.data).toMatchObject({ label: 'Updated Label', description: 'Consumer E2E' });

    const toggledOff = await apiJson(`/api/v1/aliases/${alias.id}/toggle`, {
      method: 'POST',
      headers: authHeader(token1),
    });
    expect(toggledOff.status).toBe(200);
    expect((toggledOff.json!.data as { isActive: boolean }).isActive).toBe(false);

    const activeAfterToggle = await apiJson('/api/v1/aliases?active=true', {
      headers: authHeader(token1),
    });
    expect(activeAfterToggle.status).toBe(200);
    const afterItems = (activeAfterToggle.json!.data as { items: { id: string }[] }).items;
    expect(afterItems.some((a) => a.id === alias.id)).toBe(false);

    // 7. Change password -> old JWT 401 -> new JWT 200
    const cp = await apiJson('/api/v1/auth/change-password', {
      method: 'POST',
      headers: authHeader(token1),
      body: JSON.stringify({ currentPassword: 'Password1', newPassword: 'Password2' }),
    });
    expect(cp.status).toBe(200);
    const token2 = (cp.json!.data as { token: string }).token;

    const oldAuth = await apiJson('/api/v1/auth/profile', {
      headers: authHeader(token1),
    });
    expect(oldAuth.status).toBe(401);

    const newAuth = await apiJson('/api/v1/auth/profile', {
      headers: authHeader(token2),
    });
    expect(newAuth.status).toBe(200);

    // 8. Delete account -> JWT 401
    const del = await apiJson('/api/v1/auth/account', {
      method: 'DELETE',
      headers: authHeader(token2),
      body: JSON.stringify({ password: 'Password2' }),
    });
    expect(del.status).toBe(200);

    const afterDelete = await apiJson('/api/v1/auth/profile', {
      headers: authHeader(token2),
    });
    expect(afterDelete.status).toBe(401);
  });

  it('public alias management contract: create -> manage GET -> block glob -> invalid pattern 400 -> unblock -> delete -> GET 404', async () => {
    const unique = `pub${Date.now()}`;
    const destEmail = `${unique}@inbox.local`;

    // 1. Create public alias
    const created = await apiJson('/api/v1/alias', {
      method: 'POST',
      body: JSON.stringify({ destinationEmail: destEmail, customAlias: unique, label: 'Contract' }),
    });
    expect(created.status).toBe(201);
    const data = created.json!.data as { fullAddress: string; managementToken: string };
    expect(data.fullAddress).toBe(`${unique}@dev.makeanon.local`);

    // 2. Manage GET
    const initial = await apiJson(`/api/v1/manage/${data.managementToken}`);
    expect(initial.status).toBe(200);
    expect(initial.json!.data).toMatchObject({
      fullAddress: data.fullAddress,
      destinationEmail: destEmail,
      label: 'Contract',
      blockedSenders: [],
    });

    // 3. Block glob pattern
    const blocked = await apiJson(`/api/v1/manage/${data.managementToken}/block`, {
      method: 'POST',
      body: JSON.stringify({ email: '*@spam.local', isPattern: true }),
    });
    expect(blocked.status).toBe(200);
    const senderId = (blocked.json!.data as { id: string }).id;

    const afterBlock = await apiJson(`/api/v1/manage/${data.managementToken}`);
    expect(afterBlock.status).toBe(200);
    expect(
      ((afterBlock.json!.data as { blockedSenders: { id: string; email: string }[] }).blockedSenders)
        .some((s) => s.id === senderId && s.email === '*@spam.local')
    ).toBe(true);

    // 4. Invalid pattern returns 400
    const badPattern = await apiJson(`/api/v1/manage/${data.managementToken}/block`, {
      method: 'POST',
      body: JSON.stringify({ email: 'not-a-valid-pattern', isPattern: true }),
    });
    expect(badPattern.status).toBe(400);
    expect(badPattern.json).toMatchObject({ success: false });
    expect(typeof badPattern.json?.error).toBe('string');

    // 5. Unblock
    const unblocked = await apiJson(`/api/v1/manage/${data.managementToken}/block/${senderId}`, {
      method: 'DELETE',
    });
    expect(unblocked.status).toBe(200);

    const afterUnblock = await apiJson(`/api/v1/manage/${data.managementToken}`);
    expect(afterUnblock.status).toBe(200);
    expect((afterUnblock.json!.data as { blockedSenders: unknown[] }).blockedSenders).toHaveLength(0);

    // 6. Delete -> GET 404
    const deleted = await apiJson(`/api/v1/manage/${data.managementToken}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);

    const gone = await apiJson(`/api/v1/manage/${data.managementToken}`);
    expect(gone.status).toBe(404);
    expect(gone.json).toMatchObject({ success: false });
  });

  it('error envelopes: malformed JSON 400 and unknown API path 404', async () => {
    const malformed = await apiJson('/api/v1/auth/login', {
      method: 'POST',
      body: '{invalid-json',
    });
    expect(malformed.status).toBe(400);
    expect(malformed.json).toMatchObject({
      success: false,
      error: 'Malformed JSON in request body',
    });

    const missing = await apiJson('/api/v1/does-not-exist');
    expect(missing.status).toBe(404);
    expect(missing.json).toMatchObject({
      success: false,
      error: 'Not found',
    });
  });
});
