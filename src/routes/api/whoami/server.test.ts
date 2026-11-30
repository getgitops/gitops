import { describe, expect, it } from 'vitest';
import { GET } from './+server';

const call = (locals: object) => GET({ locals } as any);

describe('GET /api/whoami', () => {
  it('describes a manual MCP key', async () => {
    const response = await call({ apiKey: { id: 'k', name: 'Laptop', audience: 'mcp' } });
    expect(await response.json()).toEqual({
      type: 'api_key',
      audience: 'mcp',
      name: 'Laptop',
      oauth: false,
    });
  });

  it('flags an OAuth key', async () => {
    const response = await call({
      apiKey: { id: 'k', name: 'Claude (OAuth)', audience: 'mcp', oauth: true },
    });
    expect(await response.json()).toMatchObject({ audience: 'mcp', oauth: true });
  });

  it('defaults the audience of a plain key to api', async () => {
    const response = await call({ apiKey: { id: 'k', name: 'CI' } });
    expect(await response.json()).toMatchObject({ audience: 'api', oauth: false });
  });

  it('describes a session', async () => {
    const response = await call({ user: { id: 'user-1' } });
    expect(await response.json()).toEqual({ type: 'user', userId: 'user-1' });
  });

  it('is 401 without authentication', async () => {
    expect((await call({})).status).toBe(401);
  });
});
