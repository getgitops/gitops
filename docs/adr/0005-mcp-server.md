# ADR 0005: MCP server for AI agents, a stateless client of the public API

- Status: Proposed
- Date: 2026-11-30
- Issues: #122 (epic), #123

## Context

Developers work more and more through AI agents (Claude Code in the terminal or in VS Code). We want
an agent to answer "is this service healthy and secure?" without leaving the conversation: the
Code Report of a service (last analysis, score, vulnerabilities, security policy), its monitoring
(up/degraded/down, uptime, open incidents), the CVEs that affect it and those published for the
technologies the organization follows. It must also be able to create a monitor.

The [Model Context Protocol](https://modelcontextprotocol.io) (MCP) is the standard way to give an
agent tools. Constraints:

- GitDB is the only persistence and holds secrets (vault, monitor headers). A new process must not
  get another path to it.
- Permissions, audit and rate limits already live in GitOps. A second implementation would drift.
- Anything a tool returns enters the LLM context, may be logged by the client and may be sent to a
  model provider. Secrets must never get there, and responses must be small.

## Decision

### A separate, stateless service that only talks to the public API

A new service, **`gitops-mcp`** (repository `getgitops/gitops-mcp`, own release cycle), published
at `https://mcp.cloud.getgitops.com/mcp` (development: `mcp.cloud.dev.getgitops.com`).

```
Claude Code ──MCP (HTTP + Bearer gvs_…)──▶ gitops-mcp ──REST + same Bearer──▶ GitOps API ──▶ GitDB
                                            (stateless)                       (permissions, audit,
                                                                               vault blocked)
```

- **No GitDB access, no credentials of its own, no state.** Every tool call is one or more REST
  calls to the GitOps API (`/api/...`) forwarding the caller's `Authorization` header unchanged.
  The API is the only place where permissions, audit, rate limit and the vault block are applied:
  the MCP server cannot do anything the user cannot do in the UI.
- **Transport: Streamable HTTP, stateless mode** (current MCP spec, no `Mcp-Session-Id`, no SSE
  resumption). Any replica can answer any request, so it scales horizontally behind a plain load
  balancer.
- It never logs the `Authorization` header, header values of monitors or response bodies; it logs
  the tool name, the status of the API call and the duration.

### Authentication: a personal API key with `audience: 'mcp'`

- `ApiKeyEntity` gets `audience: 'api' | 'mcp'` (default `api`; existing keys are unchanged).
- An MCP key is always **personal** (`userId` set, `projectId = null`, no role): it acts **with the
  permissions of its user** in every organization and project, with the most-specific-wins rule of
  sessions (`canForUser`). A cluster admin's MCP key is a cluster admin, minus vault.
- Only `mcp` keys get this delegation in v1. Existing personal `api` keys have no role and
  therefore no permission today; giving them the user's permissions would silently widen tokens
  already handed out, so that change, if ever wanted, is a separate decision.
- The client is configured with a header, which Claude Code supports, so **OAuth 2.1 is not needed
  in v1**:

  ```bash
  claude mcp add --transport http gitops https://mcp.cloud.getgitops.com/mcp \
    --header "Authorization: Bearer gvs_…"
  ```

  OAuth is only required for the Claude.ai web/desktop connectors (future phase, #132).

### Vault is out, with two independent barriers

1. **The MCP server has no vault tool** and no generic "call any endpoint" tool.
2. **The API refuses vault to any `mcp` key**, whatever its user's role allows:
   - `hooks.server.ts` answers **403** to an `mcp` key on `/api/vault/**`, before any handler;
   - `cancanService.canApiKey()` denies every permission matching `*:vault:*` to an `mcp` key, so
     a vault permission checked from any other route is denied too.

Either barrier alone keeps vault out; the e2e suite tests the second one directly (a Project Admin's
`mcp` key gets 403 on `/api/vault/secret`).

### Audit, usage and rate limit

- Calls made with an `mcp` key run with the actor `mcp:<key name>` (`runWithActor`), so audit
  entries show what an agent did. `api` keys keep `apikey:<name>`. `lastUsedAt` is updated as for
  any key.
- Rate limit per `mcp` key (`RateLimiter`, key = api key id): `MCP_RATE_LIMIT_PER_MINUTE`
  (default 120). Over the limit: **429** with `Retry-After` (seconds) and code `rate_limited`.
  Agents loop; this protects GitDB from a runaway one. It is per process, like every other limiter.

### Monitor headers and body are blocked in v1

A header that a monitor needs is almost always a token. If an agent could set it, the token would
travel through the conversation (and the model provider). In v1:

- an `mcp` key cannot send `headers` or `body` when creating a monitor: **400** with code
  `mcp_monitor_secrets_not_allowed`. Other keys and sessions keep today's behaviour;
- no endpoint ever returns header values or the body, only `headerNames`, `hasHeaders`, `hasBody`.

Editing and deleting monitors are out of scope in v1.

## API contract

New endpoints live under `/api/...` without a version (decided: the API is not versioned for now).
They are thin handlers over the existing module services, **permission-first**, and work for
sessions and for every API key (not only `mcp`).

### Conventions

- **Success**: a single resource is the JSON object itself; a list is
  `{ "items": [...], "nextCursor": string | null }`.
- **Errors** (normalized, all new endpoints):

  ```json
  { "error": "Human readable message", "code": "machine_code", "errors": { "field": "code" } }
  ```

  `errors` only on validation failures. Codes: `unauthorized` (401), `forbidden` (403),
  `not_found` (404), `invalid_request` (400), `invalid_cursor` (400), `validation_failed` (400/422
  with `errors`), `mcp_monitor_secrets_not_allowed` (400), `module_disabled` (409),
  `rate_limited` (429).

- **Not found vs forbidden**: a project, service, monitor or organization the caller cannot read
  is a **404** (its existence is not revealed). 403 only when the caller can read the resource but
  not perform the action.
- **Pagination**: `limit` (default 25, max 100) and `cursor` (opaque base64url string returned as
  `nextCursor`; a cursor that does not decode is `invalid_cursor`).
- **Trimming**: no SBOMs, raw scanner payloads or full advisory texts. Strings that can be long
  (`summary`, `description`) are cut (300 characters) with the full text only on the detail
  endpoint, if at all.
- IDs are the GitDB uuids. `GET /api/projects` returns slugs too, so an agent can map what the
  user says ("the billing project") to ids.

Shared helpers for these conventions live in `#lib/server/api/` (response helpers, pagination,
`isMcpCaller(locals)`), so every new handler uses the same ones.

### Discovery and Code Report (#125)

| Endpoint                                                                               | Permission                                | Returns                                                                                                                                                      |
| -------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/projects?organizationId=`                                                    | `project:project:read` per project        | visible projects: `id`, `slug`, `name`, `organization {id, slug, name}`, enabled `modules`. Without `organizationId`, every organization the caller can see  |
| `GET /api/code-report/services?projectId=`                                             | `project:codereport:reports:read`         | services with a summary of the last analysis: `id`, `name`, `lastAnalysisAt`, `score`, counts by severity, `policyCompliant`                                 |
| `GET /api/code-report/services/[id]`                                                   | `project:codereport:reports:read`         | last analysis: date, commit, branch, score, counts by severity, security policy result (`compliant`, failed rules), linked monitors (`id`, `name`, `status`) |
| `GET /api/code-report/services/[id]/vulnerabilities?severity=&fixable=&limit=&cursor=` | `project:codereport:vulnerabilities:read` | CVEs of the last analysis: `id`, `package`, `installedVersion`, `fixedVersion`, `severity`, `kev`, `title` (trimmed). Sorted by severity, then KEV           |

### Monitoring (#126)

| Endpoint                                             | Permission                           | Returns                                                                                                                                                                             |
| ---------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/monitoring/monitors?projectId=&serviceId=` | `project:monitoring:monitors:read`   | monitors: `id`, `name`, `method`, display URL, `serviceId`, `status`, `uptime24h`, `hasHeaders`, `hasBody`                                                                          |
| `GET /api/monitoring/monitors/[id]`                  | `project:monitoring:monitors:read`   | the above plus uptime 24 h/7 d/30 d, open incident, last 10 incidents, `headerNames`                                                                                                |
| `GET /api/monitoring/status?projectId=`              | `project:monitoring:monitors:read`   | `{ up, degraded, down, paused, total, openIncidents: [{monitorId, name, status, since, cause}] }`                                                                                   |
| `POST /api/monitoring/monitors`                      | `project:monitoring:monitors:create` | 201 with the created monitor. Through `MonitorService`: same field codes (`monitoring.errors.<code>`), `modules.monitoring` must be on (`module_disabled`), private targets blocked |
| `POST /api/monitoring/monitors/[id]/test`            | `project:monitoring:monitors:test`   | result of one check: `status`, `httpStatus`, `latencyMs`, `error` (no URL query, no header values)                                                                                  |

### CVE feed by technology (#127)

| Endpoint                                                                                  | Permission                                                                     | Returns                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/cves/watchlist?organizationId=`                                                 | `organization:cves:feed:read`                                                  | followed technologies (catalog and custom) and minimum severity                                                                                                                             |
| `GET /api/cves/feed?organizationId=&technology=&severity=&kev=&affectsMe=&limit=&cursor=` | `organization:cves:feed:read` (+ `organization:projects:read` for `affectsMe`) | advisories from `cveFeedQueryService` (**GitDB only, never an external source**): `id`, `aliases`, `severity`, `cvss`, `epss`, `kev`, `technologies`, `summary`, `publishedAt`, `affectsMe` |
| `GET /api/cves/[cve]?organizationId=`                                                     | `organization:cves:feed:read`                                                  | detail: CVSS, EPSS, KEV, fixed versions, references; affected projects/services only with `organization:projects:read`                                                                      |

With `CVE_FEED_ENABLED=false` the three answer an empty result with `feedEnabled: false`, not an
error. "Te afecta" requires `organization:projects:read`, as in the UI.

## MCP tool catalog v1

Tools are read-only unless marked. Each returns **a short text summary first** (one or two lines an
agent can repeat to the user: "billing-api: score 72, 2 critical, policy failed") **followed by
compact JSON** (only the fields above, nulls dropped). Lists carry `nextCursor` and the tool
accepts `cursor`, so the agent pages instead of receiving everything.

| Tool                           | API                                                  |
| ------------------------------ | ---------------------------------------------------- |
| `list_projects`                | `GET /api/projects`                                  |
| `list_services`                | `GET /api/code-report/services`                      |
| `get_service_report`           | `GET /api/code-report/services/[id]`                 |
| `list_service_vulnerabilities` | `GET /api/code-report/services/[id]/vulnerabilities` |
| `get_monitoring_status`        | `GET /api/monitoring/status`                         |
| `list_monitors`                | `GET /api/monitoring/monitors`                       |
| `get_monitor`                  | `GET /api/monitoring/monitors/[id]`                  |
| `create_monitor` (write)       | `POST /api/monitoring/monitors` (no headers/body)    |
| `test_monitor` (write)         | `POST /api/monitoring/monitors/[id]/test`            |
| `get_cve_watchlist`            | `GET /api/cves/watchlist`                            |
| `list_cve_feed`                | `GET /api/cves/feed`                                 |
| `get_cve`                      | `GET /api/cves/[cve]`                                |

Write tools are annotated (`readOnlyHint: false`) so clients ask the user before running them. API
errors become tool errors (`isError: true`) with the `code` and message, never a stack trace.

## Consequences

- One new deployable (`gitops-mcp`) with no secrets of its own; revoking the user's key cuts the
  agent off at once.
- The public API grows by ~12 endpoints that the UI could later use instead of page loaders.
- The vault block depends on `audience`; a future key type must decide explicitly whether it gets
  vault.
- The rate limit is per process: with several GitOps replicas the effective limit is multiplied.
  Acceptable for v1, as for the other limiters.

## Out of scope (v1)

Vault and secrets in general; editing or deleting monitors; launching scans; alerts and channels;
State IaC (possible v2); OAuth 2.1 and Claude.ai connectors (#132).
