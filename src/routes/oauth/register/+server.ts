import { OAuthRegistrationError, oauthService } from '#modules/auth';
import { RateLimiter } from '#lib/server/infra/rate-limit';
import { oauthDisabled, oauthError, oauthJson, oauthPreflight } from '#lib/server/oauth/http';

// POST /oauth/register: RFC 7591 dynamic registration of public clients (ADR 0006). Every client
// is a GitDB commit, so it is limited per address (per process, like the other limiters).
const registrationLimiter = new RateLimiter({ limit: 20, windowMs: 60 * 60 * 1000 });

function clientAddress(event: { getClientAddress(): string }): string {
  try {
    return event.getClientAddress();
  } catch {
    return 'unknown';
  }
}

export const POST = async (event) => {
  if (!oauthService.isEnabled()) return oauthDisabled();

  const decision = registrationLimiter.consume(clientAddress(event));
  if (!decision.allowed) {
    return oauthJson(
      { error: 'invalid_client_metadata', error_description: 'Too many registrations' },
      429,
      { 'retry-after': String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))) },
    );
  }

  let body: unknown;
  try {
    body = await event.request.json();
  } catch {
    return oauthError(400, 'invalid_client_metadata', 'The body must be JSON');
  }

  try {
    const client = await oauthService.register(body);
    return oauthJson(
      {
        client_id: client.clientId,
        client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000),
        client_name: client.clientName,
        redirect_uris: client.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      201,
    );
  } catch (error) {
    if (error instanceof OAuthRegistrationError) {
      return oauthError(400, error.code, error.message);
    }
    throw error;
  }
};

export const OPTIONS = () => oauthPreflight();
