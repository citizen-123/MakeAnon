/**
 * Functional test suite: end-to-end consumer journeys through the real
 * Express app using the stateful in-memory Prisma mock pattern.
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
    {
      id: 'dom-1',
      domain: 'makeanon.info',
      description: 'Primary',
      isActive: true,
      isDefault: true,
      isPublic: true,
      aliasCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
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

function sortRows(rows: any[], orderBy?: Record<string, 'asc' | 'desc'>) {
  if (!orderBy) return rows;
  const entries = Object.entries(orderBy);
  if (entries.length === 0) return rows;
  const [field, dir] = entries[0];
  const factor = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = a[field] instanceof Date ? a[field].getTime() : a[field];
    const bv = b[field] instanceof Date ? b[field].getTime() : b[field];
    if (av === bv) return 0;
    if (av === null || av === undefined) return 1;
    if (bv === null || bv === undefined) return -1;
    return av < bv ? -factor : factor;
  });
}

const mockDb: any = {
  $queryRaw: jest.fn(async () => [1]),
  $transaction: jest.fn(async (fn: any) => fn(mockDb)),
  domain: {
    findMany: jest.fn(async ({ where }: any = {}) => store.domains.filter((d) => matchWhere(d, where))),
    findUnique: jest.fn(async ({ where }: any) => store.domains.find((d) => matchWhere(d, where)) || null),
    create: jest.fn(async ({ data }: any) => {
      const row = {
        id: data.id || crypto.randomUUID(),
        description: null,
        isActive: true,
        isDefault: false,
        isPublic: true,
        aliasCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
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
      const row = {
        id: data.id || crypto.randomUUID(),
        isActive: true,
        isAdmin: false,
        emailVerified: false,
        maxAliases: 100,
        tokenVersion: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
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
    findMany: jest.fn(async ({ where, orderBy, skip = 0, take }: any = {}) => {
      let rows = sortRows(store.aliases.filter((a) => matchWhere(a, where)), orderBy);
      if (typeof take === 'number') rows = rows.slice(skip, skip + take);
      else if (skip > 0) rows = rows.slice(skip);
      return rows.map(hydrateAlias);
    }),
    create: jest.fn(async ({ data }: any) => {
      if (store.aliases.some((a) => a.fullAddress === data.fullAddress)) {
        throw Object.assign(new Error('Unique'), { code: 'P2002' });
      }
      const row = {
        forwardCount: 0,
        blockedCount: 0,
        lastForwardAt: null,
        disabledAt: null,
        userId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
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
      const existing = store.blockedSenders.find(
        (b) => b.aliasId === where.aliasId_email.aliasId && b.email === where.aliasId_email.email
      );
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

const mockInvalidateAliasCache = jest.fn(async (_addr: string) => undefined);
const mockInvalidateDomainsCache = jest.fn(async () => undefined);

jest.mock('../../services/database', () => ({ __esModule: true, default: mockDb }));
jest.mock('../../services/redis', () => ({
  getRedisClient: jest.fn(() => null),
  isRedisConnected: jest.fn(() => false),
  checkRateLimit: jest.fn(async () => ({ allowed: true, remaining: 50, resetAt: new Date(Date.now() + 60000) })),
  invalidateAliasCache: mockInvalidateAliasCache,
  invalidateDomainsCache: mockInvalidateDomainsCache,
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

describe('Consumer journeys (end-to-end HTTP workflows)', () => {
  let app: Express;

  beforeAll(async () => {
    delete process.env.BASE_URL;
    app = (await import('../../app')).default;
  });

  beforeEach(() => {
    resetStore();
    mockInvalidateAliasCache.mockClear();
    mockInvalidateDomainsCache.mockClear();
  });

  it('Account security lifecycle: signup -> login -> private alias -> password change revokes old JWT -> delete account', async () => {
    const signup = await request(app)
      .post('/api/v1/auth/signup')
      .send({ email: 'consumer@example.com', password: 'Password1', name: 'Consumer' });
    expect(signup.status).toBe(201);
    const signupToken = signup.body.data.token as string;

    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'consumer@example.com', password: 'Password1' });
    expect(login.status).toBe(200);
    const oldToken = login.body.data.token as string;

    const alias = await request(app)
      .post('/api/v1/aliases')
      .set('Authorization', `Bearer ${oldToken}`)
      .send({ customAlias: 'secpriv', label: 'Security' });
    expect(alias.status).toBe(201);
    const fullAddress = alias.body.data.fullAddress as string;
    expect(store.domains[0].aliasCount).toBe(1);

    const cp = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${oldToken}`)
      .send({ currentPassword: 'Password1', newPassword: 'Password2' });
    expect(cp.status).toBe(200);
    const newToken = cp.body.data.token as string;

    expect((await request(app).get('/api/v1/aliases').set('Authorization', `Bearer ${oldToken}`)).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/profile').set('Authorization', `Bearer ${signupToken}`)).status).toBe(401);
    expect((await request(app).get('/api/v1/aliases').set('Authorization', `Bearer ${newToken}`)).status).toBe(200);

    mockInvalidateAliasCache.mockClear();
    mockInvalidateDomainsCache.mockClear();

    const del = await request(app)
      .delete('/api/v1/auth/account')
      .set('Authorization', `Bearer ${newToken}`)
      .send({ password: 'Password2' });
    expect(del.status).toBe(200);
    expect(store.aliases).toHaveLength(0);
    expect(store.domains[0].aliasCount).toBe(0);
    expect(mockInvalidateAliasCache).toHaveBeenCalledWith(fullAddress);
    expect(mockInvalidateDomainsCache).toHaveBeenCalled();

    expect((await request(app).get('/api/v1/auth/profile').set('Authorization', `Bearer ${newToken}`)).status).toBe(401);
    expect((await request(app).get('/api/v1/aliases').set('Authorization', `Bearer ${newToken}`)).status).toBe(401);
  });

  it('Public alias expiry & disable lifecycle: expiresIn -> scheduledDeletion unverified -> verify -> disable (30d) -> re-enable -> delete', async () => {
    const beforeCreate = Date.now();
    const created = await request(app)
      .post('/api/v1/alias')
      .send({ destinationEmail: 'expiry@example.com', customAlias: 'expiring', expiresIn: 7 });
    expect(created.status).toBe(201);
    const mgmtToken = created.body.data.managementToken as string;
    const expiresAt = new Date(created.body.data.expiresAt).getTime();
    expect(expiresAt - beforeCreate).toBeGreaterThan(6 * 24 * 3600 * 1000);
    expect(expiresAt - beforeCreate).toBeLessThan(8 * 24 * 3600 * 1000);

    const unverifiedView = await request(app).get(`/api/v1/manage/${mgmtToken}`);
    expect(unverifiedView.status).toBe(200);
    expect(unverifiedView.body.data.scheduledDeletion).toEqual(
      expect.objectContaining({ reason: expect.stringContaining('72 hours') })
    );
    const unverifiedDelMs = new Date(unverifiedView.body.data.scheduledDeletion.date).getTime() - new Date(store.aliases[0].createdAt).getTime();
    expect(unverifiedDelMs).toBe(72 * 3600 * 1000);

    const verifyToken = store.tokens[0].token as string;
    expect((await request(app).get(`/api/v1/verify/${verifyToken}`)).status).toBe(200);

    const verifiedView = await request(app).get(`/api/v1/manage/${mgmtToken}`);
    expect(verifiedView.status).toBe(200);
    expect(verifiedView.body.data.scheduledDeletion).toBeNull();

    const disabled = await request(app).patch(`/api/v1/manage/${mgmtToken}`).send({ isActive: false });
    expect(disabled.status).toBe(200);
    expect(store.aliases[0].disabledAt).toBeInstanceOf(Date);

    const disabledView = await request(app).get(`/api/v1/manage/${mgmtToken}`);
    expect(disabledView.status).toBe(200);
    expect(disabledView.body.data.scheduledDeletion).toEqual(
      expect.objectContaining({ reason: expect.stringContaining('30 days') })
    );
    const disabledDays =
      (new Date(disabledView.body.data.scheduledDeletion.date).getTime() - store.aliases[0].disabledAt.getTime()) /
      (24 * 3600 * 1000);
    expect(disabledDays).toBeCloseTo(30, 0);

    const reenabled = await request(app).patch(`/api/v1/manage/${mgmtToken}`).send({ isActive: true });
    expect(reenabled.status).toBe(200);
    expect(store.aliases[0].disabledAt).toBeNull();
    expect((await request(app).get(`/api/v1/manage/${mgmtToken}`)).body.data.scheduledDeletion).toBeNull();

    expect((await request(app).delete(`/api/v1/manage/${mgmtToken}`)).status).toBe(200);
    expect(store.aliases).toHaveLength(0);
    expect(store.domains[0].aliasCount).toBe(0);
  });

  it('Sender blocking & unblocking lifecycle: exact + glob wildcard, validation errors, non-existent ID, cache invalidation', async () => {
    const created = await request(app)
      .post('/api/v1/alias')
      .send({ destinationEmail: 'blocker@example.com', customAlias: 'blocker' });
    expect(created.status).toBe(201);
    const mgmtToken = created.body.data.managementToken as string;
    const fullAddress = created.body.data.fullAddress as string;

    mockInvalidateAliasCache.mockClear();

    // Validation errors (400)
    for (const payload of [
      { email: '' },
      { email: 'not-an-email' },
      { email: 'spam@example.com', isPattern: true },
      { email: '*spam*', isPattern: true },
      { email: '*a*b*c*d*e*f*@evil.com', isPattern: true },
    ]) {
      const res = await request(app).post(`/api/v1/manage/${mgmtToken}/block`).send(payload);
      expect(res.status).toBe(400);
    }
    expect(mockInvalidateAliasCache).not.toHaveBeenCalled();

    // Exact block (lowercased)
    const exact = await request(app)
      .post(`/api/v1/manage/${mgmtToken}/block`)
      .send({ email: 'Spammer@Evil.COM', reason: 'junk' });
    expect(exact.status).toBe(200);
    expect(exact.body.data.email).toBe('spammer@evil.com');
    expect(exact.body.data.isPattern).toBe(false);
    expect(mockInvalidateAliasCache).toHaveBeenCalledTimes(1);
    expect(mockInvalidateAliasCache).toHaveBeenLastCalledWith(fullAddress);

    // Glob wildcard pattern block (lowercased + collapsed '*')
    const pattern = await request(app)
      .post(`/api/v1/manage/${mgmtToken}/block`)
      .send({ email: '*@NEWS.***Spam.org', isPattern: true });
    expect(pattern.status).toBe(200);
    expect(pattern.body.data.email).toBe('*@news.*spam.org');
    expect(pattern.body.data.isPattern).toBe(true);
    expect(mockInvalidateAliasCache).toHaveBeenCalledTimes(2);
    expect(mockInvalidateAliasCache).toHaveBeenLastCalledWith(fullAddress);

    // Unblocking a non-existent ID succeeds idempotently without removing real entries
    const missing = await request(app).delete(`/api/v1/manage/${mgmtToken}/block/does-not-exist`);
    expect(missing.status).toBe(200);
    expect(mockInvalidateAliasCache).toHaveBeenCalledTimes(3);
    expect(store.blockedSenders).toHaveLength(2);

    // Unblock exact sender
    const delExact = await request(app).delete(`/api/v1/manage/${mgmtToken}/block/${exact.body.data.id}`);
    expect(delExact.status).toBe(200);
    expect(mockInvalidateAliasCache).toHaveBeenCalledTimes(4);
    expect(mockInvalidateAliasCache).toHaveBeenLastCalledWith(fullAddress);

    const view = await request(app).get(`/api/v1/manage/${mgmtToken}`);
    expect(view.body.data.blockedSenders).toHaveLength(1);
    expect(view.body.data.blockedSenders[0].id).toBe(pattern.body.data.id);
  });

  it('Listing/pagination/sorting/filtering & cross-user isolation', async () => {
    const signupA = await request(app)
      .post('/api/v1/auth/signup')
      .send({ email: 'alice@example.com', password: 'Password1', name: 'Alice' });
    const tokenA = signupA.body.data.token as string;
    store.users[0].emailVerified = true;

    const signupB = await request(app)
      .post('/api/v1/auth/signup')
      .send({ email: 'bob@example.com', password: 'Password1', name: 'Bob' });
    const tokenB = signupB.body.data.token as string;
    store.users[1].emailVerified = true;

    const labels = ['charlie', 'alpha', 'bravo'];
    const ids: string[] = [];
    for (let i = 0; i < labels.length; i++) {
      const res = await request(app)
        .post('/api/v1/aliases')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ customAlias: `list${labels[i]}`, label: labels[i] });
      expect(res.status).toBe(201);
      ids.push(res.body.data.id as string);
      store.aliases[i].createdAt = new Date(Date.now() - (labels.length - i) * 60000);
    }

    // Toggle 'bravo' inactive so both active=true and active=false have matches
    const toggled = await request(app).post(`/api/v1/aliases/${ids[2]}/toggle`).set('Authorization', `Bearer ${tokenA}`);
    expect(toggled.status).toBe(200);
    expect(toggled.body.data.isActive).toBe(false);

    // Filter active=true / false / invalid
    const activeOnly = await request(app).get('/api/v1/aliases?active=true').set('Authorization', `Bearer ${tokenA}`);
    expect(activeOnly.status).toBe(200);
    expect(activeOnly.body.data.items).toHaveLength(2);
    expect(activeOnly.body.data.items.every((a: any) => a.isActive === true)).toBe(true);

    const inactiveOnly = await request(app).get('/api/v1/aliases?active=false').set('Authorization', `Bearer ${tokenA}`);
    expect(inactiveOnly.status).toBe(200);
    expect(inactiveOnly.body.data.items).toHaveLength(1);
    expect(inactiveOnly.body.data.items[0].id).toBe(ids[2]);

    expect((await request(app).get('/api/v1/aliases?active=maybe').set('Authorization', `Bearer ${tokenA}`)).status).toBe(400);

    // Sorting by label asc/desc
    const asc = await request(app)
      .get('/api/v1/aliases?sortBy=label&sortOrder=asc')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(asc.status).toBe(200);
    expect(asc.body.data.items.map((a: any) => a.label)).toEqual(['alpha', 'bravo', 'charlie']);

    const desc = await request(app)
      .get('/api/v1/aliases?sortBy=label&sortOrder=desc')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(desc.body.data.items.map((a: any) => a.label)).toEqual(['charlie', 'bravo', 'alpha']);

    // Unknown sortBy falls back safely to createdAt desc
    const fallback = await request(app)
      .get('/api/v1/aliases?sortBy=password')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(fallback.status).toBe(200);
    expect(fallback.body.data.items.map((a: any) => a.label)).toEqual(['bravo', 'alpha', 'charlie']);

    // Pagination + bounds clamping
    const page1 = await request(app).get('/api/v1/aliases?page=1&limit=2').set('Authorization', `Bearer ${tokenA}`);
    expect(page1.body.data.items).toHaveLength(2);
    expect(page1.body.data.pagination).toEqual({
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
      hasNext: true,
      hasPrev: false,
    });

    const page2 = await request(app).get('/api/v1/aliases?page=2&limit=2').set('Authorization', `Bearer ${tokenA}`);
    expect(page2.body.data.items).toHaveLength(1);
    expect(page2.body.data.pagination.hasNext).toBe(false);
    expect(page2.body.data.pagination.hasPrev).toBe(true);

    const clamped = await request(app).get('/api/v1/aliases?page=0&limit=999').set('Authorization', `Bearer ${tokenA}`);
    expect(clamped.body.data.pagination.page).toBe(1);
    expect(clamped.body.data.pagination.limit).toBe(100);

    // Cross-user isolation: user B cannot see or mutate user A's aliases
    const bobList = await request(app).get('/api/v1/aliases').set('Authorization', `Bearer ${tokenB}`);
    expect(bobList.status).toBe(200);
    expect(bobList.body.data.items).toHaveLength(0);

    const targetId = ids[0];
    expect((await request(app).get(`/api/v1/aliases/${targetId}`).set('Authorization', `Bearer ${tokenB}`)).status).toBe(404);
    expect(
      (await request(app).put(`/api/v1/aliases/${targetId}`).set('Authorization', `Bearer ${tokenB}`).send({ label: 'hacked' })).status
    ).toBe(404);
    expect(
      (await request(app).patch(`/api/v1/aliases/${targetId}`).set('Authorization', `Bearer ${tokenB}`).send({ isActive: false })).status
    ).toBe(404);
    expect((await request(app).post(`/api/v1/aliases/${targetId}/toggle`).set('Authorization', `Bearer ${tokenB}`)).status).toBe(404);
    expect((await request(app).delete(`/api/v1/aliases/${targetId}`).set('Authorization', `Bearer ${tokenB}`)).status).toBe(404);

    // User A's alias is intact
    const intact = await request(app).get(`/api/v1/aliases/${targetId}`).set('Authorization', `Bearer ${tokenA}`);
    expect(intact.status).toBe(200);
    expect(intact.body.data.label).toBe('charlie');
    expect(intact.body.data.isActive).toBe(true);
  });
});
