# ADR 0006: OAuth 2.1 for the MCP server, GitOps as Authorization Server

- Status: Accepted
- Date: 2026-11-30
- Issues: #132 (follows [ADR 0005](0005-mcp-server.md))

## Context

ADR 0005 authenticates MCP clients with a personal API key sent in the `Authorization` header. That
works for Claude Code, which lets you set a header. The **Claude.ai web and desktop connectors do
not**: a custom connector is added by URL and the client performs the MCP authorization flow
itself (OAuth 2.1 with PKCE, metadata discovery and dynamic client registration). Without OAuth the
MCP server cannot be used from Claude.ai.

Constraints:

- Manual MCP keys must keep working unchanged: Claude Code users and scripts depend on them.
- Permissions, audit, rate limit and the vault block already live in the Bearer path of
  `hooks.server.ts`. OAuth must reuse it, not fork it.
- Every GitDB write is a commit. Short-lived state must not be written to it.
- `gitops-mcp` stays stateless and without credentials of its own (ADR 0005).

## Decision

### GitOps is the Authorization Server; `gitops-mcp` is only the Resource Server

`gitops-mcp` (a separate repository) answers `401` to unauthenticated requests and points the client
at GitOps through its protected-resource metadata. The client discovers
`/.well-known/oauth-authorization-server` on the GitOps origin and runs the flow against it.
`gitops-mcp` validates every token by calling `GET /api/whoami` with it, so an expired or revoked
token becomes an HTTP 401 and the client refreshes it.

OAuth is **opt-in**: `MCP_OAUTH_RESOURCES` is a comma-separated list of the MCP resource URLs GitOps
may issue tokens for (for example `https://mcp.cloud.getgitops.com/mcp`). Empty or absent, every
endpoint below answers `404`. The issuer is the public origin (`ORIGIN`, or the request's origin).

### A token is an MCP API key

An OAuth access token **is** a personal `audience: 'mcp'` `ApiKeyEntity` with extra fields:
`oauthClientId` (null for manual keys; old rows without it are manual), `refreshHash` (sha256 of the
refresh token) and `refreshExpiresAt`. It lives one hour (`expiresAt`). Therefore the whole Bearer
path is reused: vault block, per-key rate limit, actor `mcp:<name>`, the user's permissions, the
disabled-user check, `lastUsedAt`, and the `api_key.created` / `api_key.revoked` events. Manual and
OAuth keys coexist; OAuth tokens never replace manual keys.

### Endpoints

| Endpoint                                      | Notes                                                                                                                                   |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 metadata: `S256` only, `token_endpoint_auth_methods_supported: ['none']`, scope `mcp`                                          |
| `POST /oauth/register`                        | RFC 7591 dynamic registration of **public** clients. 1-5 redirect URIs, `https` or `http` on loopback, no fragment. 20/hour per address |
| `GET /oauth/authorize` (+ form POST)          | consent page, needs a session; exact `redirect_uri` match; PKCE `S256` mandatory; `resource` must be allowed                            |
| `POST /oauth/token`                           | `authorization_code` (PKCE) and `refresh_token`; form-encoded or JSON; `Cache-Control: no-store`                                        |
| `POST /oauth/revoke`                          | RFC 7009; revokes the key behind an access or refresh token; always 200                                                                 |
| `GET /api/whoami`                             | `{ type: 'api_key', audience, name, oauth }` or `{ type: 'user', userId }`, for `gitops-mcp`                                            |

The four public endpoints read no session cookie, are CORS-open (`Access-Control-Allow-Origin: *`,
no credentials, `OPTIONS` answered) and are exempt from the CSRF origin check: they are called by
other servers, use no cookies, and the protocol authenticates them (PKCE, refresh token).
`/oauth/authorize` is **not** exempt: its form uses the session cookie. Without a session the auth
guard stores the full URL (`/oauth/authorize?...`) in the return-to cookie and the user comes back
after `/auth/login`. The consent page cannot be framed.

### Consent

The page shows the client name (declared by the client itself, so labelled as such), the host of the
redirect URI, the signed-in user and a warning: the connector acts with the user's permissions in
all organizations and projects, never reaches the vault, and can be revoked from the profile. An
unknown client or a `redirect_uri` that is not registered shows an error page and **never
redirects**; other errors redirect with `error`, `error_description`, `state` and `iss`. The action
revalidates every parameter on the server.

### Authorization code: signed, stateless, single use per process

The code is an HMAC-signed token (`signToken`, purpose `oauth-code`, key derived from the same server
secret that signs sessions) with `userId`, `clientId`, `redirectUri`, `codeChallenge`, `resource`,
`jti` and a 60-second expiry. **Nothing is written to GitDB.** Single use is enforced with an
in-memory set of redeemed `jti` with TTL, so it is **per process**: with several replicas a code
could be redeemed once on each within its minute, still needing the PKCE verifier. Accepted, like the
other in-memory limiters.

### Tokens and refresh

`authorization_code` revalidates that the user exists, is active and not disabled, creates the key
(`<client name> (OAuth)`, 1 hour) with a `gvr_` refresh token valid 30 days, and updates the client's
`lastUsedAt` (only here, to avoid commits). `refresh_token` looks the key up by `refreshHash`,
requires it not revoked, the refresh window alive, the same `client_id` and an active user, and
**rotates** both tokens in one GitDB write (`updateKeyMaterial`); the previous access and refresh
tokens stop working. The refresh window is sliding (30 days from the last refresh).

### Profile

OAuth keys show in the profile with an "OAuth" badge, the client name and "connected until
`refreshExpiresAt`". They can be revoked and **cannot be regenerated** (the UI hides it and the
service and action refuse it).

## Consequences

- The Claude.ai connector works; Claude Code with a manual key is untouched.
- Each authorization costs two or three GitDB commits (client at registration, key at exchange,
  client `lastUsedAt`), and each refresh one. The registration limit bounds abuse of the first.
- Revoking an OAuth key in the profile (or `/oauth/revoke`) cuts the connector off within the
  next request, because `gitops-mcp` checks `whoami` on every call.
- Dynamic clients are never garbage collected in this phase.
- Two simultaneous refreshes with the same token can both succeed before the rotation lands; the
  loser's token is invalid on its next use.

## Out of scope

Client ID Metadata Documents (CIMD) instead of dynamic registration; confidential clients and client
secrets; scopes beyond `mcp`; per-organization or per-project restriction of a grant; listing or
deleting registered clients; an admin switch to disable OAuth per organization (the environment
variable is the only switch); sharing the used-code set between replicas.
