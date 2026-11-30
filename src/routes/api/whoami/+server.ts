import { apiError, ok } from '#lib/server/api';

// GET /api/whoami: who the credential is, cheaply. gitops-mcp calls it to validate a token and
// answer HTTP 401 so that the client refreshes it (ADR 0006)
export const GET = ({ locals }) => {
  if (locals.apiKey) {
    return ok({
      type: 'api_key',
      audience: locals.apiKey.audience ?? 'api',
      name: locals.apiKey.name,
      oauth: locals.apiKey.oauth === true,
    });
  }
  if (locals.user) return ok({ type: 'user', userId: locals.user.id });
  return apiError(401, 'unauthorized', 'Authentication required');
};
