import { oauthService } from '#modules/auth';
import { oauthDisabled, oauthJson, oauthPreflight, readOAuthBody } from '#lib/server/oauth/http';

// POST /oauth/revoke: RFC 7009. Always 200, so it never says whether the token existed (ADR 0006)
export const POST = async ({ request }) => {
  if (!oauthService.isEnabled()) return oauthDisabled();
  const body = await readOAuthBody(request);
  await oauthService.revoke(body?.token);
  return oauthJson({});
};

export const OPTIONS = () => oauthPreflight();
