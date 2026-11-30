import { describe, expect, it, vi } from 'vitest';

const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const validation = vi.hoisted(() => ({ value: null as any }));

vi.mock('$app/env/private', () => ({ ORIGIN: 'https://gitops.example.com' }));
vi.mock('#modules/auth', () => ({
  oauthService: {
    isEnabled: () => true,
    validateAuthorizeRequest: async () => validation.value,
    issueCode: () => 'signed-code',
  },
}));

// the real `redirect` of @sveltejs/kit: it is what refuses undeclared external origins
import { actions, load } from './+page.server';

const ok = {
  ok: true,
  client: { clientId: 'goc_1', clientName: 'Claude' },
  redirectUri: REDIRECT,
  codeChallenge: 'c',
  resource: 'https://mcp.example.com/mcp',
  state: 'st',
};

async function redirected(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error: any) {
    return { status: error.status, location: new URL(error.location) };
  }
  throw new Error('expected a redirect');
}

function decide(decision: string) {
  return actions.decision({
    request: new Request('https://gitops.example.com/oauth/authorize?/decision', {
      method: 'POST',
      body: new URLSearchParams({ decision }),
    }),
    locals: { user: { id: 'user-1' } },
    url: new URL('https://gitops.example.com/oauth/authorize'),
  } as any);
}

describe('/oauth/authorize redirects to the client', () => {
  it('allow: 303 with code, state and iss', async () => {
    validation.value = ok;
    const { status, location } = await redirected(decide('allow'));
    expect(status).toBe(303);
    expect(location.origin + location.pathname).toBe(REDIRECT);
    expect(Object.fromEntries(location.searchParams)).toEqual({
      code: 'signed-code',
      state: 'st',
      iss: 'https://gitops.example.com',
    });
  });

  it('deny: 303 with access_denied', async () => {
    validation.value = ok;
    const { status, location } = await redirected(decide('deny'));
    expect(status).toBe(303);
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(location.searchParams.get('state')).toBe('st');
    expect(location.searchParams.get('iss')).toBe('https://gitops.example.com');
  });

  it('load with a redirectable error: 303 with the error', async () => {
    validation.value = {
      ok: false,
      kind: 'redirect',
      redirectUri: REDIRECT,
      error: 'invalid_request',
      description: 'bad',
      state: 'st',
    };
    const { status, location } = await redirected(
      load({
        url: new URL('https://gitops.example.com/oauth/authorize'),
        setHeaders: () => {},
      } as any),
    );
    expect(status).toBe(303);
    expect(location.origin).toBe('https://claude.ai');
    expect(location.searchParams.get('error')).toBe('invalid_request');
    expect(location.searchParams.get('iss')).toBe('https://gitops.example.com');
  });
});
