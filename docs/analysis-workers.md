# Analysis workers: internal API contract

Analysis workers (`getgitops/gitops-worker`) pull jobs from GitOps, clone the repository, run the
scanners and push the results back. This document is the contract between both repositories. Design
background: [ADR 0007](adr/0007-repo-discovery.md), "Queue and workers".

Workers have no GitDB access and no user identity. They only know this API.

## Configuration

| Variable                   | Where                   | Meaning                                                                                                                                                                                         |
| -------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ANALYSIS_WORKER_TOKEN`    | GitOps and every worker | Shared secret. Without it on GitOps the whole API answers `503 workers_not_configured`. Only valid under `/api/internal/analysis-jobs/**`: it is not an API key and is refused everywhere else. |
| `ANALYSIS_WORKERS_ENABLED` | GitOps                  | `false`: nothing is queued and `claim` always answers `204`.                                                                                                                                    |
| `BODY_SIZE_LIMIT`          | GitOps (adapter-node)   | The container image sets 25 MB (`26214400`); results larger than that are refused with `413`.                                                                                                   |

GitOps runs a single replica while the queue is in memory; workers can be many. Do not expose
`/api/internal/**` to the public internet if you can avoid it.

## Requests

Every request is `POST`, JSON, with:

```
Authorization: Bearer <ANALYSIS_WORKER_TOKEN>
X-Worker-Id: <id>            # ^[a-zA-Z0-9._:-]{1,64}$, stable per worker process
Content-Type: application/json
```

Responses are JSON with `Cache-Control: no-store`. Errors look like `{ "error": "<code>", "detail"?: "<code>" }`.

Common errors:

| Status | `error`                  | When                                                                                                                                                      |
| ------ | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 503    | `workers_not_configured` | GitOps has no `ANALYSIS_WORKER_TOKEN`.                                                                                                                    |
| 401    | `invalid_worker_token`   | Missing or wrong bearer token.                                                                                                                            |
| 400    | `invalid_worker_id`      | Missing or malformed `X-Worker-Id`.                                                                                                                       |
| 413    | `payload_too_large`      | Body over 25 MB.                                                                                                                                          |
| 409    | `lease_lost`             | The job is not (any more) running for this worker: its lease expired, it finished, or another worker holds it. Stop working on it and discard everything. |

The audit actor of anything a worker causes in GitDB or the event log is `worker:<X-Worker-Id>`.

## Flow

```
claim -> token -> clone -> (heartbeat every heartbeatSeconds, in the background)
      -> scan -> result (one call per tool) -> complete
                 \-> fail            (anything unrecoverable)
```

1. `claim` until a job comes back. On `204` wait a few seconds and ask again.
2. `token` right before cloning (tokens last about an hour; ask again if the clone is retried late).
3. Shallow-clone `repository.cloneUrl` at `job.sha`, or at the HEAD of `job.ref` when `sha` is `null`.
   Pass the token through `GIT_ASKPASS`, never in the URL, never in logs. Username `x-access-token`.
   Do not run anything from the repository (no install scripts, hooks, submodules or LFS).
4. Send `heartbeat` every `heartbeatSeconds`. A `409 lease_lost` means abandon the job.
5. For each tool in `job.tools` send `result` (completed or failed).
6. Send `complete`. Tools without a result are failed with `no_result`.
7. Anything unrecoverable (clone failed, out of disk...) -> `fail` instead of `complete`.

A worker that dies simply stops sending heartbeats: after the lease expires GitOps retries the job
(up to 3 attempts, 30 s then 2 min backoff).

## Endpoints

### `POST /api/internal/analysis-jobs/claim`

Body (optional): `{ "leaseSeconds": 120 }` (clamped to 30..600, default 120).

`200`:

```json
{
  "job": {
    "id": "uuid",
    "provider": "github",
    "ref": "main",
    "sha": "40-hex or null",
    "tools": ["trivy", "syft", "gitleaks"],
    "trigger": "manual | push | initial_sync",
    "attempt": 1,
    "analysisIds": { "trivy": "uuid", "syft": "uuid", "gitleaks": "uuid" },
    "repository": {
      "fullName": "acme/api",
      "cloneUrl": "https://github.com/acme/api.git",
      "defaultBranch": "main"
    }
  },
  "leaseSeconds": 120,
  "heartbeatSeconds": 40
}
```

`204` (no body): no job is eligible, or `ANALYSIS_WORKERS_ENABLED=false`. Jobs are handed out
`manual` > `push` > `initial_sync`, FIFO inside each; at most `ANALYSIS_INITIAL_SYNC_CONCURRENCY`
initial analyses run at once per organization, and a service/branch never runs twice at the same time.

`sha: null` means "resolve the HEAD of `ref` yourself and report it as `commit` in your first `result`".
Nothing else about the organization, project, service or connection is exposed.

### `POST /api/internal/analysis-jobs/{id}/heartbeat`

No body. `200 { "leaseExpiresAt": "ISO" }` or `409 lease_lost`.

### `POST /api/internal/analysis-jobs/{id}/token`

No body. `200 { "token": "...", "expiresAt": "ISO" }`: a GitHub installation token limited to the
job's repository with `contents: read`. Only issued while the job runs for this worker.

| Status | `error`                                                                                | Meaning                                                                            |
| ------ | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 409    | `lease_lost`                                                                           | Not your job.                                                                      |
| 409    | `repository_unavailable`                                                               | The connection or repository is gone or suspended. `fail` with `retryable: false`. |
| 502    | `provider_unavailable` (`detail`: `rate_limited`, `provider_error` or `network_error`) | Transient: retry the call, or `fail` with `retryable: true`.                       |
| 422    | `provider_refused` (`detail`: provider code)                                           | Permanent: `fail` with `retryable: false`.                                         |

The token is never logged by GitOps; do not log it either.

### `POST /api/internal/analysis-jobs/{id}/result`

Body:

```json
{ "tool": "trivy", "status": "completed", "result": { }, "commit": "40-hex" }
{ "tool": "trivy", "status": "failed", "error": "scanner exited with 2" }
```

- `tool` must be one of `job.tools` (otherwise `400 unknown_tool`).
- `completed` requires `result`: the raw scanner JSON (same shape the CLI sends to
  `/api/code-report/scan`). GitOps freezes the summary and security policy evaluation and publishes
  `code_report.analysis.completed`.
- `failed`: `error` is flattened and cut to 200 characters. No secrets, no paths with tokens.
- `commit` (7..64 hex): the real SHA that was analyzed. Send it at least once when `sha` was `null`;
  it updates the git info of every analysis of the job.
- Sending a tool twice gives `409 already_reported`. Invalid bodies give `400 invalid_request`.

`200 { "analysisId": "uuid" }`.

### `POST /api/internal/analysis-jobs/{id}/complete`

No body. `200 { "status": "completed" }`. Closes the job; analyses still open (no `result` sent) are
failed with `no_result`. Call it after the last `result`, even if some tools failed.

### `POST /api/internal/analysis-jobs/{id}/fail`

Body: `{ "code": "clone_failed", "retryable": true }`. `code` matches `^[a-z_]{1,40}$`.

`200 { "outcome": "retry" | "failed", "attempt": 2, "notBefore"?: "ISO" }`.

- `retryable: true` (network, provider 5xx, worker problems) and attempts left (max 3): the job goes
  back to the queue (`outcome: retry`, not before `notBefore`) and its analyses return to `queued`.
- Otherwise `outcome: failed`: analyses become `failed` with `code` as their error.

Suggested codes: `clone_failed`, `checkout_failed`, `repository_too_large`, `scan_timeout`,
`network`, `provider_unavailable`, `internal_error`.
