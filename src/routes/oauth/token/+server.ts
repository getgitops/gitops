import { OAuthTokenError, oauthService } from '#modules/auth';
import {
  oauthDisabled,
  oauthError,
  oauthJson,
  oauthPreflight,
  readOAuthBody,
} from '#lib/server/oauth/http';

// POST /oauth/token: authorization_code (PKCE) and refresh_token grants for public clients (ADR 0006)
export const POST = async ({ request }) => {
  if (!oauthService.isEnabled()) return oauthDisabled();

  const body = await readOAuthBody(request);
  if (!body) {
    return oauthError(
      400,
      'invalid_request',
      'Send application/x-www-form-urlencoded (or JSON) parameters',
    );
  }

  try {
    if (body.grant_type === 'authorization_code') {
      return oauthJson(
        await oauthService.exchangeCode({
          code: body.code,
          redirectUri: body.redirect_uri,
          clientId: body.client_id,
          codeVerifier: body.code_verifier,
          resource: body.resource,
        }),
      );
    }
    if (body.grant_type === 'refresh_token') {
      return oauthJson(
        await oauthService.refresh({
          refreshToken: body.refresh_token,
          clientId: body.client_id,
        }),
      );
    }
    return oauthError(
      400,
      'unsupported_grant_type',
      'grant_type must be authorization_code or refresh_token',
    );
  } catch (error) {
    if (error instanceof OAuthTokenError) {
      return oauthError(error.status, error.code, error.message);
    }
    throw error;
  }
};

export const OPTIONS = () => oauthPreflight();
