import { error, redirect } from '@sveltejs/kit';
import { oauthService, type AuthorizeValidation } from '#modules/auth';
import { oauthIssuer } from '#lib/server/oauth/http';

// GET /oauth/authorize: consent screen of the OAuth flow of the MCP connector (ADR 0006). The
// session is required (the auth guard sends the user to /auth/login and back with the same query).

const PARAMS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'code_challenge',
  'code_challenge_method',
  'state',
  'resource',
  'scope',
] as const;

function readParams(source: URLSearchParams | FormData) {
  const params: Record<string, string | null> = {};
  for (const name of PARAMS) {
    const value = source.get(name);
    params[name] = typeof value === 'string' ? value : null;
  }
  return params;
}

/** `redirect_uri` plus the given response parameters; the client's own query is kept. */
function callbackUrl(
  redirectUri: string,
  issuer: string,
  state: string | null,
  values: Record<string, string>,
): string {
  const target = new URL(redirectUri);
  for (const [name, value] of Object.entries(values)) target.searchParams.set(name, value);
  if (state !== null) target.searchParams.set('state', state);
  target.searchParams.set('iss', issuer);
  return target.toString();
}

function errorRedirect(
  validation: Extract<AuthorizeValidation, { kind: 'redirect' }>,
  issuer: string,
) {
  return callbackUrl(validation.redirectUri, issuer, validation.state, {
    error: validation.error,
    error_description: validation.description,
  });
}

/**
 * 303 to the client's `redirect_uri`. SvelteKit 3 refuses external redirects unless their origin
 * is declared; this one is safe because the URI was matched exactly against the registered ones.
 */
function redirectToClient(redirectUri: string, location: string): never {
  throw redirect(303, location, { external: [new URL(redirectUri).origin] });
}

export async function load({ url, setHeaders }) {
  if (!oauthService.isEnabled()) throw error(404, 'Not found');
  // the consent screen must not be framed (clickjacking on "Allow")
  setHeaders({ 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" });

  const validation = await oauthService.validateAuthorizeRequest(readParams(url.searchParams));
  if (!validation.ok) {
    if (validation.kind === 'page') return { invalid: validation.description };
    redirectToClient(validation.redirectUri, errorRedirect(validation, oauthIssuer(url)));
  }

  return {
    invalid: null,
    clientName: validation.client.clientName,
    redirectHost: new URL(validation.redirectUri).host,
    params: { ...readParams(url.searchParams), resource: validation.resource },
  };
}

export const actions = {
  decision: async ({ request, locals, url }) => {
    if (!locals.user) throw redirect(302, '/auth/login');
    if (!oauthService.isEnabled()) throw error(404, 'Not found');

    const form = await request.formData();
    const validation = await oauthService.validateAuthorizeRequest(readParams(form));
    if (!validation.ok) {
      if (validation.kind === 'page') throw error(400, validation.description);
      redirectToClient(validation.redirectUri, errorRedirect(validation, oauthIssuer(url)));
    }

    const issuer = oauthIssuer(url);
    if (form.get('decision') !== 'allow') {
      redirectToClient(
        validation.redirectUri,
        callbackUrl(validation.redirectUri, issuer, validation.state, {
          error: 'access_denied',
          error_description: 'The user denied the request',
        }),
      );
    }

    const code = oauthService.issueCode({
      userId: locals.user.id,
      clientId: validation.client.clientId,
      redirectUri: validation.redirectUri,
      codeChallenge: validation.codeChallenge,
      resource: validation.resource,
    });
    redirectToClient(
      validation.redirectUri,
      callbackUrl(validation.redirectUri, issuer, validation.state, { code }),
    );
  },
};
