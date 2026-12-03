# ADR 0007: Repository discovery (GitHub App) and analysis workers

- Status: Accepted
- Date: 2026-12-02
- Epic: #150

## Context

Today a Code Report service only gets analyses when the team adds `gops creport scan` (or the
GitHub Action) to its pipeline. We want teams to connect their Git provider once and get every
selected repository analyzed on push, without touching any pipeline. GitHub comes first; Bitbucket
and GitLab must fit later without redesigning anything.

Constraints: GitDB is the only persistence layer and we do not add a database or a queue backend.
Customer code is untrusted. No long-lived provider credential may be stored.

## Decision

### Two levels: the organization connects, the project chooses

```
Organization ──1:N──▶ git_connections ──1:N──▶ git_repositories (catalog)
                       (N per provider)              │ assigned to at most one project (v1)
Project ───────────────────────────────────────────▶ code_report_services.source
```

- A **connection** (`git_connections`) is one GitHub App installation (later: one Bitbucket
  workspace, one GitLab group). An organization can have **any number of connections of each
  provider** (`acme` and `acme-labs` on GitHub, plus a personal account). Everything below it
  (repositories, tokens, webhooks, jobs) is resolved by `connectionId`; there is no such thing as
  "the GitHub of the organization".
- **Syncing is organizational**: it reconciles each connection's allowed repositories into one
  catalog (`git_repositories`), managed from `/org/<org>/settings/integrations` with
  `organization:integrations:*`.
- **Each project picks** repositories from the catalog; one Code Report service is created per
  repository (`code_report_services.source = { provider, connectionId, repositoryId }`) with
  `project:codereport:repositories:*`. In v1 a repository belongs to at most one project.
- Repositories added to a connection later do **not** create services on their own: they show up
  as `available` in the catalog.

### Data model (main GitDB)

| Table                      | Key fields                                                                                                                                                                                                       | Notes                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `git_connections`          | `organizationId`, `provider`, `name`, `externalId`, `accountLogin`, `accountType`, `repositorySelection`, `status` (`active` \| `suspended` \| `removed`), `createdBy`, `lastSyncedAt`, `lastError`              | unique `(provider, externalId)`: an installation belongs to one GitOps organization. No secret is stored.                  |
| `git_repositories`         | `organizationId`, `connectionId`, `provider`, `externalId`, `fullName`, `defaultBranch`, `private`, `archived`, `status` (`available` \| `assigned` \| `disconnected`), `projectId`, `serviceId`, `lastSyncedAt` | unique `(connectionId, externalId)`. `externalId` is the provider's stable numeric id, never the name (repos get renamed). |
| `git_provider_settings`    | `organizationId`, `branches`, `tools`                                                                                                                                                                            | organization defaults for analysis (one row per organization).                                                             |
| `code_report_services` (+) | `source`, `analysisSettings`                                                                                                                                                                                     | `source` null for CLI-only services. `analysisSettings` overrides the organization defaults.                               |

A repository removed from a connection, deleted, or belonging to a removed connection becomes
`disconnected`: its service and its history are kept. `lastError` stores short codes
(`installation_not_found`, `rate_limited`…), never the provider's message.

`code_report_services.slug` is globally unique, so services created from repositories get a
numeric suffix on collision (`api`, `api-2`…).

### Linking repositories to services that already exist

A service created by the CLI (no `source`) can be connected later: `linkExistingService` (service
settings tab, `project:codereport:repositories:create`) sets its `source` and assigns the
repository without touching its slug, name or analyses. Adding repositories to a project does the
same on its own when a service **of that project** without `source` matches the repository name:
first by slug (`normalizeServiceSlug(repo)`), then by the service name normalized to a slug (only
if exactly one matches). A match that already has a `source`, or lives in another project, is not
reused: the repository gets a new service with a suffix. `AssignResult` reports `created` and
`linked` separately.

### GitHub App, not OAuth App

A GitHub App gives per-installation permissions chosen by the customer, webhooks for every
repository of the installation without creating one per repo, and installation tokens that expire
in one hour. Permissions: `Contents: read`, `Metadata: read`. Events: `push`, `installation`,
`installation_repositories`, `repository`. No write permission in v1.

Configuration (environment, `readGithubAppConfig()` following `google-sso.config.ts`: a missing or
invalid value disables the integration and logs why, the UI never breaks):
`GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`,
`GITHUB_APP_PRIVATE_KEY` (PEM, `\n` escapes accepted), `GITHUB_APP_WEBHOOK_SECRET`, and
`GITHUB_API_URL` / `GITHUB_WEB_URL` (default `https://api.github.com` / `https://github.com`;
overridden by e2e fakes). The App manifest lives in `docs/github-app/manifest.json`.

Tokens are never stored: an App JWT (RS256, 10 min) is minted from the private key and exchanged
for an installation token, cached in memory until 5 minutes before it expires. Workers get a token
scoped to the job's single repository.

### Connecting an installation safely

A valid `state` alone is not enough: anyone could send a victim's `installation_id` back to the
setup URL with their own `state` and link the victim's repositories to their organization. So the
App has **"Request user authorization (OAuth) during installation"** enabled and the setup URL
checks ownership:

```
"Add connection → GitHub" (form action, organization:integrations:create)
  └─▶ {GITHUB_WEB_URL}/apps/<slug>/installations/new?state=<signToken('git-connect', {org, user, nonce}, 15 min)>
        └─▶ GitHub installs, authorizes the user
              └─▶ /integrations/github/setup?installation_id&setup_action&code&state   (session required)
                    1. verify state: signature, expiry, same user, nonce unused (in-memory, single use)
                    2. exchange `code` for a user token (client id/secret), call GET /user/installations,
                       require `installation_id` in it; the user token is discarded right away
                    3. GET /app/installations/{id} with the App JWT (account, selection)
                    4. create or reactivate the connection; refuse if another organization owns it
                    5. sync the connection's repositories, redirect to the integrations page
```

`setup_action=update` (repositories changed on GitHub) with an existing connection only triggers a
sync. A setup request without a valid `state` (installed from github.com directly) shows a page
asking to connect from GitOps. Removing a connection in GitOps marks it `removed`, disconnects its
repositories and links to GitHub to uninstall the App.

### Webhook

`POST /api/integrations/github/webhook`, public in `hooks.server.ts` and authenticated only by
`X-Hub-Signature-256` (HMAC-SHA256 over the raw body, constant-time compare, checked before parsing
JSON). Deliveries are deduplicated by `X-GitHub-Delivery` (in memory, 24 h). The handler answers
2xx quickly and does the work asynchronously. Events are mapped to a connection by
`installation.id`; unknown installations are logged and ignored.

| Event                                                                           | Effect                                                    |
| ------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `installation` `deleted` / `suspend` / `unsuspend` / `new_permissions_accepted` | connection status; `deleted` disconnects its repositories |
| `installation_repositories` `added` / `removed`                                 | catalog sync of that connection                           |
| `repository` `renamed` / `archived` / `unarchived` / `deleted` / `transferred`  | catalog row update                                        |
| `push` (branches only, not deletions)                                           | analysis job if `shouldAnalyze()` (see below)             |

### Analysis settings

Organization defaults (`git_provider_settings`): branch patterns (empty = the repository's default
branch; globs like `release/*`) and tools (`trivy`, `syft`, `gitleaks`). Each service may override
branches and tools and switch off "analyze on push" (`analysisSettings`). `shouldAnalyze(push,
repository, settings)` is a pure domain function.

### Queue and workers: in memory, pull-based, same model as monitoring (ADR 0002)

- `AnalysisQueue` interface with `InMemoryAnalysisQueue` (one per process, on `globalThis`). Jobs
  carry ids and refs only, never tokens. A **restart loses pending jobs**, and we accept it: the
  next push analyzes again. On startup, analyses left `queued` / `in_progress` are marked `failed`
  with `interrupted`. The interface is shaped so a `RedisAnalysisQueue` can replace it later.
- While the queue is in memory, **GitOps runs a single replica**. Workers can be many.
- Coalescing: at most one pending job per service and branch (a newer push replaces its SHA).
  Priority `manual` > `push` > `initial_sync`. Initial analyses are limited to
  `ANALYSIS_INITIAL_SYNC_CONCURRENCY` (default 2) running at once per organization.
- Workers live in their own repository (`getgitops/gitops-worker`, own releases) and talk to
  `/api/internal/analysis-jobs/**` with the shared `ANALYSIS_WORKER_TOKEN` (constant-time compare,
  like `MONITORING_WORKER_TOKEN`): `claim` (lease + heartbeat), `token` (installation token scoped
  to the job's repository, only for the worker holding the lease), `result`, `fail`. Workers have
  no GitDB access.
- `ANALYSIS_WORKERS_ENABLED` (default `true`): when `false`, connections and syncing still work but
  nothing is queued and the UI says so.
- Scanning logic is extracted from the CLI into `@getgitops/scanner` so CLI and worker produce the
  same results.

### Threat model

- **Untrusted code**: workers only shallow-clone and run static scanners; nothing from the
  repository is executed (no install scripts, hooks, submodules or LFS in v1). Size and time limits,
  unprivileged user, workspace removed in `finally`, symlinks never followed outside it.
- **Token leakage**: installation tokens go through `GIT_ASKPASS`, never in URLs, logs, events,
  GitDB or API responses. The private key and the webhook secret only live in the environment.
- **Cross-tenant linking**: prevented by the ownership check above and the
  `(provider, externalId)` uniqueness.
- **Forged webhooks**: signature check before parsing; replayed deliveries are no-ops.

### Provider abstraction

`GitProvider` (in `$modules/git-providers`) exposes what the rest of the code needs: get an
installation/account, list allowed repositories (paginated), mint a clone token scoped to one
repository, verify and parse webhooks into provider-neutral events. `GithubProvider` implements it;
`FakeGitProvider` serves tests. Bitbucket and GitLab become new implementations plus their
connect flow.

## Consequences

- Teams get analyses without CI changes; the CLI and the GitHub Action keep working, and every
  analysis records its `trigger` (`push`, `manual`, `initial_sync`, `ci`).
- One GitOps replica while the queue is in memory; a restart drops queued work.
- New permissions: `organization:integrations:*` (Organization Admin) and
  `project:codereport:repositories:*` (Project Admin). Existing roles are not migrated.

## Out of scope (v1)

Persistent queue (Redis), Bitbucket (#166), GitLab, GitHub Enterprise Server, monorepos with several
services per repository, pull request analysis/checks/comments, container image scanning,
submodules and Git LFS.
