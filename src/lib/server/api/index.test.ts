import { describe, expect, it } from 'vitest';
import {
  apiError,
  badRequest,
  encodeCursor,
  forbidden,
  isMcpCaller,
  list,
  notFound,
  ok,
  paginate,
  parsePagination,
} from './index';

const url = (qs = '') => new URL(`http://x.test/api/things${qs}`);

describe('errors', () => {
  it('apiError builds the JSON body and headers', async () => {
    const res = apiError(422, 'validation_failed', 'Bad', { name: 'required' }, { 'x-a': '1' });
    expect(res.status).toBe(422);
    expect(res.headers.get('x-a')).toBe('1');
    expect(await res.json()).toEqual({
      error: 'Bad',
      code: 'validation_failed',
      errors: { name: 'required' },
    });
  });

  it('omits errors when absent', async () => {
    expect(await apiError(401, 'unauthorized', 'No').json()).toEqual({
      error: 'No',
      code: 'unauthorized',
    });
  });

  it('shortcuts use defaults', async () => {
    expect(notFound().status).toBe(404);
    expect(await notFound().json()).toEqual({ error: 'Not found', code: 'not_found' });
    expect(await forbidden().json()).toEqual({ error: 'Forbidden', code: 'forbidden' });
    const bad = badRequest('x', 'invalid_cursor');
    expect(bad.status).toBe(400);
    expect((await bad.json()).code).toBe('invalid_cursor');
    expect((await badRequest('x').json()).code).toBe('invalid_request');
  });

  it('ok and list', async () => {
    const created = ok({ a: 1 }, 201);
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ a: 1 });
    expect(await ok({ a: 1 }).status).toBe(200);
    expect(await list([1, 2], 'c').json()).toEqual({ items: [1, 2], nextCursor: 'c' });
  });
});

describe('parsePagination', () => {
  it('uses defaults', () => {
    expect(parsePagination(url())).toEqual({ ok: true, limit: 25, offset: 0 });
    expect(parsePagination(url(), { defaultLimit: 10 })).toEqual({
      ok: true,
      limit: 10,
      offset: 0,
    });
  });

  it('clamps limit to the max', () => {
    expect(parsePagination(url('?limit=500'))).toEqual({ ok: true, limit: 100, offset: 0 });
    expect(parsePagination(url('?limit=50'), { maxLimit: 20 })).toMatchObject({ limit: 20 });
  });

  it.each(['abc', '0', '-1', '', '1.5'])('rejects limit=%s', async (v) => {
    const r = parsePagination(url(`?limit=${v}`));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(400);
      expect((await r.response.json()).code).toBe('invalid_request');
    }
  });

  it('round-trips a cursor', () => {
    const r = parsePagination(url(`?cursor=${encodeCursor(40)}`));
    expect(r).toEqual({ ok: true, limit: 25, offset: 40 });
  });

  it.each([
    '!!!',
    Buffer.from('nope').toString('base64url'),
    Buffer.from('{"o":-1}').toString('base64url'),
    Buffer.from('{"o":1.5}').toString('base64url'),
    Buffer.from('{"o":"1"}').toString('base64url'),
    Buffer.from('null').toString('base64url'),
  ])('rejects invalid cursor %s', async (c) => {
    const r = parsePagination(url(`?cursor=${c}`));
    expect(r.ok).toBe(false);
    if (!r.ok) expect((await r.response.json()).code).toBe('invalid_cursor');
  });
});

describe('paginate', () => {
  const all = [1, 2, 3, 4, 5];

  it('walks pages until nextCursor is null', () => {
    const first = paginate(all, { limit: 2, offset: 0 });
    expect(first.items).toEqual([1, 2]);
    expect(first.nextCursor).not.toBeNull();

    const p = parsePagination(url(`?limit=2&cursor=${first.nextCursor}`));
    if (!p.ok) throw new Error('unexpected');
    const second = paginate(all, p);
    expect(second.items).toEqual([3, 4]);

    const last = paginate(all, { limit: 2, offset: 4 });
    expect(last).toEqual({ items: [5], nextCursor: null });
  });

  it('returns null cursor when exactly at the end', () => {
    expect(paginate(all, { limit: 5, offset: 0 }).nextCursor).toBeNull();
    expect(paginate(all, { limit: 2, offset: 10 })).toEqual({ items: [], nextCursor: null });
  });
});

describe('isMcpCaller', () => {
  it('detects the mcp audience only', () => {
    expect(isMcpCaller({ apiKey: { audience: 'mcp' } })).toBe(true);
    expect(isMcpCaller({ apiKey: { audience: 'api' } })).toBe(false);
    expect(isMcpCaller({ apiKey: {} })).toBe(false);
    expect(isMcpCaller({ apiKey: null })).toBe(false);
    expect(isMcpCaller({})).toBe(false);
  });
});
