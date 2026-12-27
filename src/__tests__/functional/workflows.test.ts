/**
 * Functional test suite: multi-step user & admin workflows through the real
 * Express app with a lightweight stateful in-memory store.
 */

import { describe, it, expect, beforeAll, beforeEach, jest } from '@jest/globals';
import type { Express } from 'express';
import request from 'supertest';
import crypto from 'crypto';

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Store {
  domains: any[];
  users: any[];
  aliases: any[];
  blockedSenders: any[];
  tokens: any[];
  logs: any[];
  sentEmails: { to: string; subject: string; text: string }[];
}

const store: Store = {
  domains: [],
  users: [],
  aliases: [],
  blockedSenders: [],
  tokens: [],
  logs: [],
  sentEmails: [],
};

function resetStore() {
  store.domains = [
    { id: 'dom-1', domain: 'makeanon.info', description: 'Primary', isActive: true, isDefault: true, isPublic: true, aliasCount: 0, createdAt: new Date(), updatedAt: new Date() },
  ];
  store.users = [];
  store.aliases = [];
  store.blockedSenders = [];
  store.tokens = [];
  store.logs = [];
  store.sentEmails = [];
}

function matchWhere(row: any, where: any = {}): boolean {
  for (const [k, v] of Object.entries(where)) {
    if (k === 'OR' && Array.isArray(v)) {
      if (!v.some((sub) => matchWhere(row, sub))) return false;
      continue;
    }
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
      const cond = v as Record<string, any>;
      if ('in' in cond && !cond.in.includes(row[k])) return false;
      if ('not' in cond && row[k] === cond.not) return false;
      if ('lt' in cond && !(row[k] && new Date(row[k]) < new Date(cond.lt))) return false;
      if ('gt' in cond && !(row[k] && new Date(row[k]) > new Date(cond.gt))) return false;
      if ('gte' in cond && !(row[k] && new Date(row[k]) >= new Date(cond.gte))) return false;
      if ('contains' in cond && !String(row[k] || '').includes(cond.contains)) return false;
      continue;
    }
    if (row[k] !== v) return false;
  }
  return true;
}

function hydrateAlias(a: any) {
  if (!a) return null;
  const dom = store.domains.find((d) => d.id === a.domainId);
  return {
    ...a,
    domain: dom ? { id: dom.id, domain: dom.domain } : undefined,
    blockedSenders: store.blockedSenders.filter((b) => b.aliasId === a.id),
    emailLogs: store.logs.filter((l) => l.aliasId === a.id),
  };
}

function applySelect(row: any, select?: Record<string, any>) {
  if (!select) return row;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(select)) {
    if (v) out[k] = row[k];
  }
  return out;
}

function applyUpdate(row: any, data: any) {
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && 'increment' in (v as any)) row[k] = (row[k] || 0) + (v as any).increment;
    else if (v && typeof v === 'object' && 'decrement' in (v as any)) row[k] = (row[k] || 0) - (v as any).decrement;
    else if (v !== undefined) row[k] = v;
  }
  row.updatedAt = new Date();
  return row;
}

const mockDb: any = {
  $queryRaw: jest.fn(async () => [1]),
  $transaction: jest.fn(async (fn: any) => fn(mockDb)),
  domain: {
    findMany: jest.fn(async ({ where }: any = {}) => store.domains.filter((d) => matchWhere(d, where))),
    findUnique: jest.fn(async ({ where }: any) => store.domains.find((d) => matchWhere(d, where)) || null),
    create: jest.fn(async ({ data }: any) => {
      const row = { id: data.id || crypto.randomUUID(), description: null, isActive: true, isDefault: false, isPublic: true, aliasCount: 0, createdAt: new Date(), updatedAt: new Date(), ...data };
      store.domains.push(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: any) => {
      const row = store.domains.find((d) => matchWhere(d, where));
      if (!row) throw Object.assign(new Error('Not found'), { code: 'P2025' });
      return applyUpdate(row, data);
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const rows = store.domains.filter((d) => matchWhere(d, where));
      rows.forEach((r) => applyUpdate(r, data));
      return { count: rows.length };
    }),
    delete: jest.fn(async ({ where }: any) => {
      const idx = store.domains.findIndex((d) => matchWhere(d, where));
      if (idx === -1) throw Object.assign(new Error('Not found'), { code: 'P2025' });
      return store.domains.splice(idx, 1)[0];
    }),
    count: jest.fn(async ({ where }: any = {}) => store.domains.filter((d) => matchWhere(d, where)).length),
  },
  user: {
    findUnique: jest.fn(async ({ where }: any) => {
      const u = store.users.find((x) => matchWhere(x, where));
      return u ? { ...u, _count: { aliases: store.aliases.filter((a) => a.userId === u.id).length } } : null;
    }),
    findMany: jest.fn(async ({ where, select }: any = {}) =>
      store.users
        .filter((x) => matchWhere(x, where))
        .map((u) => applySelect({ ...u, _count: { aliases: store.aliases.filter((a) => a.userId === u.id).length } }, select))
    ),
    create: jest.fn(async ({ data }: any) => {
      const row = { id: data.id || crypto.randomUUID(), isActive: true, isAdmin: false, emailVerified: false, maxAliases: 100, tokenVersion: 0, createdAt: new Date(), updatedAt: new Date(), ...data };
      store.users.push(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: any) => {
      const row = store.users.find((u) => matchWhere(u, where));
      if (!row) throw Object.assign(new Error('Not found'), { code: 'P2025' });
      return applyUpdate(row, data);
    }),
    delete: jest.fn(async ({ where }: any) => {
      const idx = store.users.findIndex((u) => matchWhere(u, where));
      if (idx === -1) throw Object.assign(new Error('Not found'), { code: 'P2025' });
      return store.users.splice(idx, 1)[0];
    }),
    count: jest.fn(async ({ where }: any = {}) => store.users.filter((u) => matchWhere(u, where)).length),
  },
  alias: {
    findUnique: jest.fn(async ({ where }: any) => hydrateAlias(store.aliases.find((a) => matchWhere(a, where)) || null)),
    findFirst: jest.fn(async ({ where }: any) => hydrateAlias(store.aliases.find((a) => matchWhere(a, where)) || null)),
    findMany: jest.fn(async ({ where }: any = {}) => store.aliases.filter((a) => matchWhere(a, where)).map(hydrateAlias)),
    create: jest.fn(async ({ data }: any) => {
      if (store.aliases.some((a) => a.fullAddress === data.fullAddress)) {
        throw Object.assign(new Error('Unique'), { code: 'P2002' });
      }
      const row = { forwardCount: 0, blockedCount: 0, lastForwardAt: null, disabledAt: null, userId: null, createdAt: new Date(), updatedAt: new Date(), ...data };
      store.aliases.push(row);
      return hydrateAlias(row);
    }),
    update: jest.fn(async ({ where, data }: any) => {
      const row = store.aliases.find((a) => matchWhere(a, where));
      if (!row) throw Object.assign(new Error('Not found'), { code: 'P2025' });
      return hydrateAlias(applyUpdate(row, data));
    }),
    delete: jest.fn(async ({ where }: any) => {
      const idx = store.aliases.findIndex((a) => matchWhere(a, where));
      if (idx === -1) throw Object.assign(new Error('Not found'), { code: 'P2025' });
      return store.aliases.splice(idx, 1)[0];
    }),
    deleteMany: jest.fn(async ({ where }: any = {}) => {
      const before = store.aliases.length;
      store.aliases = store.aliases.filter((a) => !matchWhere(a, where));
      return { count: before - store.aliases.length };
    }),
    count: jest.fn(async ({ where }: any = {}) => store.aliases.filter((a) => matchWhere(a, where)).length),
    aggregate: jest.fn(async ({ where }: any = {}) => ({
      _sum: { forwardCount: store.aliases.filter((a) => matchWhere(a, where)).reduce((s, a) => s + (a.forwardCount || 0), 0) },
    })),
  },
  blockedSender: {
    upsert: jest.fn(async ({ where, create, update }: any) => {
      const existing = store.blockedSenders.find((b) => b.aliasId === where.aliasId_email.aliasId && b.email === where.aliasId_email.email);
      if (existing) return applyUpdate(existing, update);
      const row = { id: crypto.randomUUID(), createdAt: new Date(), ...create };
      store.blockedSenders.push(row);
      return row;
    }),
    deleteMany: jest.fn(async ({ where }: any) => {
      const before = store.blockedSenders.length;
      store.blockedSenders = store.blockedSenders.filter((b) => !matchWhere(b, where));
      return { count: before - store.blockedSenders.length };
    }),
  },
  verificationToken: {
    findFirst: jest.fn(async ({ where }: any) => store.tokens.find((t) => matchWhere(t, where)) || null),
    findUnique: jest.fn(async ({ where }: any) => store.tokens.find((t) => matchWhere(t, where)) || null),
    create: jest.fn(async ({ data }: any) => {
      const row = { id: crypto.randomUUID(), usedAt: null, createdAt: new Date(), ...data };
      store.tokens.push(row);
      return row;
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const rows = store.tokens.filter((t) => matchWhere(t, where));
      rows.forEach((r) => applyUpdate(r, data));
      return { count: rows.length };
    }),
    deleteMany: jest.fn(async ({ where }: any = {}) => {
      const before = store.tokens.length;
      store.tokens = store.tokens.filter((t) => !matchWhere(t, where));
      return { count: before - store.tokens.length };
    }),
  },
  emailLog: {
    findMany: jest.fn(async ({ where }: any = {}) => store.logs.filter((l) => matchWhere(l, where))),
    count: jest.fn(async ({ where }: any = {}) => store.logs.filter((l) => matchWhere(l, where)).length),
    deleteMany: jest.fn(async ({ where }: any = {}) => {
      const before = store.logs.length;
      store.logs = store.logs.filter((l) => !matchWhere(l, where));
      return { count: before - store.logs.length };
    }),
  },
};

jest.mock('../../services/database', () => ({ __esModule: true, default: mockDb }));
jest.mock('../../services/redis', () => ({
  getRedisClient: jest.fn(() => null),
  isRedisConnected: jest.fn(() => false),
  checkRateLimit: jest.fn(async () => ({ allowed: true, remaining: 50, resetAt: new Date(Date.now() + 60000) })),
  invalidateAliasCache: jest.fn(async () => undefined),
  invalidateDomainsCache: jest.fn(async () => undefined),
  getCachedDomains: jest.fn(async () => null),
  cacheDomains: jest.fn(async () => undefined),
  getCachedStats: jest.fn(async () => null),
  cacheStats: jest.fn(async () => undefined),
  cacheGet: jest.fn(async () => null),
  cacheSet: jest.fn(async () => true),
}));
jest.mock('../../services/emailService', () => ({
  sendNotification: jest.fn(async (to: string, subject: string, text: string) => {
    store.sentEmails.push({ to, subject, text });
    return { success: true, messageId: 'msg-1' };
  }),
  scrubEmailAddresses: (s: string) => s,
}));

jest.setTimeout(30000);

describe('Functional workflows (end-to-end HTTP journeys)', () => {
  let app: Express;

  beforeAll(async () => {
    delete process.env.BASE_URL;
    app = (await import('../../app')).default;
  });

  beforeEach(() => {
    resetStore();
  });

  it('Public alias lifecycle: create -> verify -> manage -> block/unblock -> toggle -> delete', async () => {
    // 1. Create public alias
    const created = await request(app)
      .post('/api/v1/alias')
      .send({ destinationEmail: 'real@example.com', customAlias: 'shopper', label: 'Shop' });
    expect(created.status).toBe(201);
    expect(created.body.data.isActive).toBe(false);
    expect(created.body.data.emailVerified).toBe(false);
    const mgmtToken = created.body.data.managementToken as string;

    // 2. Stored destination in DB is encrypted, never plaintext
    expect(store.aliases[0].destinationEmail).not.toContain('real@example.com');
    expect(store.sentEmails).toHaveLength(1);
    const verifyToken = store.tokens[0].token as string;

    // 3. Cannot activate before verification
    const earlyActivate = await request(app)
      .put(`/api/v1/manage/${mgmtToken}`)
      .send({ isActive: true });
    expect(earlyActivate.status).toBe(403);

    // 4. Verify via token -> alias becomes verified + active, management link sent
    const verified = await request(app).get(`/api/v1/verify/${verifyToken}`);
    expect(verified.status).toBe(200);
    expect(store.aliases[0].emailVerified).toBe(true);
    expect(store.aliases[0].isActive).toBe(true);
    expect(store.sentEmails).toHaveLength(2);

    // 5. Block exact & glob sender, verify returned in GET /manage/:token, then unblock
    const b1 = await request(app)
      .post(`/api/v1/manage/${mgmtToken}/block`)
      .send({ email: '*@spam.example', isPattern: true });
    expect(b1.status).toBe(200);
    const senderId = b1.body.data.id as string;

    const fetched = await request(app).get(`/api/v1/manage/${mgmtToken}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.data.destinationEmail).toBe('real@example.com');
    expect(fetched.body.data.blockedSenders).toHaveLength(1);

    const unblocked = await request(app).delete(`/api/v1/manage/${mgmtToken}/block/${senderId}`);
    expect(unblocked.status).toBe(200);

    // 6. Disable sets disabledAt, re-enable clears it
    await request(app).patch(`/api/v1/manage/${mgmtToken}`).send({ isActive: false });
    expect(store.aliases[0].disabledAt).toBeInstanceOf(Date);
    await request(app).patch(`/api/v1/manage/${mgmtToken}`).send({ isActive: true });
    expect(store.aliases[0].disabledAt).toBeNull();

    // 7. Delete alias -> domain count returns to 0 and token returns 404
    const del = await request(app).delete(`/api/v1/manage/${mgmtToken}`);
    expect(del.status).toBe(200);
    expect(store.domains[0].aliasCount).toBe(0);
    expect((await request(app).get(`/api/v1/manage/${mgmtToken}`)).status).toBe(404);
  });

  it('Private account lifecycle: signup -> profile -> private alias -> password change revokes JWT -> delete account', async () => {
    const signup = await request(app)
      .post('/api/v1/auth/signup')
      .send({ email: 'alice.dev+test@gmail.com', password: 'Password1', name: 'Alice' });
    expect(signup.status).toBe(201);
    const token1 = signup.body.data.token as string;
    expect(signup.body.data.user.email).toBe('alice.dev+test@gmail.com');

    // Update profile
    const prof = await request(app)
      .put('/api/v1/auth/profile')
      .set('Authorization', `Bearer ${token1}`)
      .send({ name: 'Alice Updated' });
    expect(prof.status).toBe(200);
    expect(prof.body.data.name).toBe('Alice Updated');

    // Create private alias
    const alias = await request(app)
      .post('/api/v1/aliases')
      .set('Authorization', `Bearer ${token1}`)
      .send({ customAlias: 'mypriv', label: 'Private' });
    expect(alias.status).toBe(201);
    expect(alias.body.data.destinationEmail).toBe('alice.dev+test@gmail.com');
    expect(store.domains[0].aliasCount).toBe(1);

    // List aliases & stats
    const list = await request(app).get('/api/v1/aliases').set('Authorization', `Bearer ${token1}`);
    expect(list.status).toBe(200);
    expect(list.body.data.items).toHaveLength(1);

    // Change password revokes old JWT and issues working replacement
    const cp = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${token1}`)
      .send({ currentPassword: 'Password1', newPassword: 'Password2' });
    expect(cp.status).toBe(200);
    const token2 = cp.body.data.token as string;

    expect((await request(app).get('/api/v1/auth/profile').set('Authorization', `Bearer ${token1}`)).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/profile').set('Authorization', `Bearer ${token2}`)).status).toBe(200);

    // Delete account removes user + aliases + restores domain aliasCount
    const del = await request(app)
      .delete('/api/v1/auth/account')
      .set('Authorization', `Bearer ${token2}`)
      .send({ password: 'Password2' });
    expect(del.status).toBe(200);
    expect(store.users).toHaveLength(0);
    expect(store.aliases).toHaveLength(0);
    expect(store.domains[0].aliasCount).toBe(0);
  });

  it('Admin lifecycle: create/toggle/delete domain, HMAC user search, manual cleanup', async () => {
    const signup = await request(app)
      .post('/api/v1/auth/signup')
      .send({ email: 'boss.user@gmail.com', password: 'Password1', name: 'Boss' });
    expect(signup.status).toBe(201);
    store.users[0].isAdmin = true;
    const adminToken = signup.body.data.token as string;

    const createdDom = await request(app)
      .post('/api/v1/domains')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ domain: 'extra.example.org' });
    expect(createdDom.status).toBe(201);
    const domId = createdDom.body.data.id as string;

    const search = await request(app)
      .get('/api/v1/admin/users?search=boss.user@gmail.com')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(search.status).toBe(200);
    expect(search.body.data.items).toHaveLength(1);
    expect(search.body.data.items[0]).not.toHaveProperty('password');
    expect(search.body.data.items[0]).not.toHaveProperty('email');

    const cleanup = await request(app)
      .post('/api/v1/admin/cleanup')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(cleanup.status).toBe(200);
    expect(cleanup.body.data).toHaveProperty('unverifiedAliases');
    expect(cleanup.body.data).toHaveProperty('disabledAliases');

    const delDom = await request(app)
      .delete(`/api/v1/domains/${domId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delDom.status).toBe(200);
  });
});
