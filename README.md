# GitOps

GitOps is an open source internal developer platform for managing identity, project operations,
security reports, and infrastructure state in one place.

Built with SvelteKit, TypeScript, and [GitDB](https://github.com/getgitops/gitdb), it keeps
operational data versioned and auditable in Git.

> GitOps is under active development. We welcome contributions that improve reliability,
> documentation, testing, accessibility, and the product experience.

## Features

- Identity and access management for users, organizations, projects, roles, permissions,
  invitations, sessions, and API keys.
- Cluster-wide Google sign-in (OpenID Connect) alongside local email and password login.
- Security reporting for vulnerabilities, SBOMs, secrets, licenses, and services.
- Pulumi state, history, and lock visibility for S3 and Google Cloud Storage backends.
- Email alerts on platform events (security analyses, vault, projects, access, monitors), with
  filters built from an event catalog.
- HTTP uptime monitoring: monitors linked to Code Report services, uptime and latency dashboard,
  incidents, and stateless workers that scale horizontally.
- Git-backed, auditable application data through GitDB.

## Get started

Requirements: Bun 1.3+, Git 2.20+, and a GitDB repository accessible to your local environment.

```bash
git clone https://github.com/getgitops/gitops.git
cd gitops
bun install
cp .env.example .env
bun run dev
```

Set `GITDB_REPOSITORY_URL` and a long, random `GITDB_ENCRYPTION_KEY` in `.env`. The development
server is available at `http://localhost:5173`.

Private runtime variables are declared in `src/env.ts` and imported from `$app/env/private`.
When adding one, keep its existing consumer defaults and validation.
Logging defaults to `pino-pretty` in development and structured GCP JSON in production.
Use `LOG_MODE=standard|gcp` and `LOG_FORMAT=pretty|json` to override these defaults.

### GitDB read cache

GitOps preloads every current entity table into RAM after GitDB clones or opens the
local repository. Startup readiness includes this preload. Queries, nested relations,
and aggregates read the cache first; cache misses fall back to GitDB and repopulate it.
Cache hits do not stat or read files, reconstruct chunks, or clone entire tables before
filtering and pagination. Only the returned rows are cloned to isolate callers.

GitDB remains the source of truth for writes, schema validation, commits, and audit
history. GitOps serializes writes per entity and refreshes that entity's cache after
each write, including actor-scoped writes. Failed cache operations are logged and
fall back to GitDB without hiding persistence errors.

The cache lives entirely in `src/lib/server/gitdb/` in this application, not in the
GitDB library. `EntityCache` defines an async `get`/`set`/`delete` contract;
`MemoryEntityCache` is the default backend. `CachedGitDb` accepts another backend
through its constructor, so a future Redis adapter can use the same repository-scoped
keys without changing repositories or query callers.

This caches the current tables, not `.git` history or unrelated files. Allow enough
Node.js heap for decoded JSON and temporary write buffers (potentially several times
the repository's on-disk size); adjust `NODE_OPTIONS=--max-old-space-size=<MiB>` for
large deployments. There is no eviction or TTL by default. The current deployment
assumes a single writer: changes made outside GitOps require restarting it to rebuild
the cache. Redis alone would not add cross-process invalidation.

The Code Report service-detail page uses a single cache projection: it returns full
results only for the latest analysis of each tool and compact counters for every
completed historical analysis. Historical chart points are not truncated; full older
reports remain available from the history page. Derived counters are memoized against
immutable cache snapshots and refreshed when those snapshots change. Debug logs named
`code report service detail loaded` include loader and analysis-loading durations;
the HTTP duration also includes ancestor loaders, SSR, and response serialization.

### Docker

```bash
cp .env.example .env
docker compose up --build
```

The container is available at `http://localhost:3000` and stores persistent data in `./data`.
The image ships `git` without an SSH client, so point `GITDB_REPOSITORY_URL` at an HTTPS remote
and authenticate with `GITDB_TOKEN` (or `GITDB_USERNAME`/`GITDB_PASSWORD`); with an SSH
(`git@...`) remote the container can commit locally but cannot push.

### Google sign-in

Google sign-in is configured once for the whole cluster, through environment variables:

1. In Google Cloud Console, open **APIs & Services → Credentials** and create an **OAuth client ID**
   of type **Web application** (configure the consent screen as *Internal* for Workspace-only
   access).
2. Under **Authorized redirect URIs** (not *JavaScript origins*), add
   `https://<your-host>/auth/sso/google/callback`. For local use add the URI of the port you run
   on, which must match exactly: `http://localhost:5173/auth/sso/google/callback` for
   `bun run dev`, `http://localhost:3000/auth/sso/google/callback` for Docker.
3. Set the variables and restart GitOps:

   ```bash
   GOOGLE_SSO_CLIENT_ID=123456789-abc.apps.googleusercontent.com
   GOOGLE_SSO_CLIENT_SECRET=...
   # optional: comma-separated Google Workspace domains allowed to sign in
   GOOGLE_SSO_ALLOWED_DOMAINS=example.com
   # optional: sign up unknown Workspace accounts of the allowed domains automatically
   GOOGLE_SSO_AUTO_PROVISION=false
   ```

The login page then shows **Continue with Google**, and every organization's **Settings → Global**
shows Google SSO as enabled for the cluster. Leave `GOOGLE_SSO_ALLOWED_DOMAINS` empty to accept
personal `@gmail.com` accounts, which carry no Workspace domain. With an *External* consent screen
in testing mode, only the accounts listed as test users can sign in.

By default only existing or invited users can sign in with Google. With
`GOOGLE_SSO_AUTO_PROVISION=true` (requires at least one allowed domain), the first Google sign-in of
an unknown `@example.com` Workspace account creates a plain GitOps User (`cluster-user`) with no organization
membership; organizations still have to invite it. Personal Google accounts are never signed up
automatically, because the domain is checked against the Workspace `hd` claim, not the email
address. If the variables are inconsistent (only one credential set, an invalid domain, or
automatic sign-up without domains), the Google button is hidden and the reason is logged.

### Alerts

Organizations and projects can get an email when something happens. Alerts live in **Settings →
Alerts** of the organization (they cover all of its projects) or of a project. Each alert watches
one event, filters it on the event's fields and emails users or roles. The same event can fire an
organization alert and a project alert; each one sends its own email.

Guided example: *tell the security team when an analysis of the `api-gateway` service has critical
vulnerabilities*.

1. Open the project's **Settings → Alerts** and click **Create alert**.
2. Event: **Analysis completed** (`code_report.analysis.completed`).
3. Conditions, matching **all**: **Service** *is* `api-gateway`, and **Critical vulnerabilities**
   *greater than* `0`.
4. Recipients: the **Project Admin** role. Throttle: one email every **30** minutes at most.
5. **Test alert** shows whether an example event matches and who would get the email, without
   sending anything. **Send test** also sends the example event to every destination: an email
   with a `[Test]` subject to those recipients (external addresses only once confirmed) and a
   message to each selected channel. Then **Create alert**.

The same alert through the API (`gvs_` project keys only manage alerts of their own project):

```bash
curl -X POST "$ORIGIN/api/alerts" \
  -H "Authorization: Bearer $GITOPS_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "projectId": "<project id>",
    "name": "Critical vulnerabilities in api-gateway",
    "eventType": "code_report.analysis.completed",
    "match": "all",
    "conditions": [
      { "field": "serviceId", "operator": "eq", "value": "<service id>" },
      { "field": "summary.critical", "operator": "gt", "value": 0 }
    ],
    "recipients": { "roleIds": ["<project-admin role id>"] },
    "throttleMinutes": 30
  }'
```

`GET /api/events/catalog?scope=project&projectId=<id>` lists the events you may alert on and their
fields. Only recipients allowed to view the event get the email, and you can only create alerts on
events you can view yourself. Some notifications are always on: users are told when their access to
an organization or project changes and when a personal API key is created on their account.

#### External email recipients

Alerts can also email people without a GitOps account (a vendor, an on-call mailbox):

1. In **Settings → Alerts**, click **Settings** and list the organization's allowed domains (needs
   `organization:settings:update`). `partner.com` matches only that domain; use `*.partner.com`
   for its subdomains. The list is empty by default, which means no external recipients.
2. In the alert, add the addresses next to users and roles (needs
   `organization:notifications:update` or `project:notifications:update`). The API takes them in
   `recipients.emails`.
3. Each new address gets a confirmation email and receives nothing until its owner confirms. Every
   alert email carries an unsubscribe link. An address added by mistake can be removed from
   **Settings** while it is still pending: its confirmation link stops working and it is taken out
   of every alert.

External recipients are not checked against GitOps permissions, so their emails leave out
sensitive fields and links into the app. Removing a domain blocks its addresses without deleting
them, and allowing it again restores them. `ORIGIN` must be set: without it, confirmation and
unsubscribe links can't be built and nothing is sent to external addresses.

#### Notification channels

Alerts can also post to chat channels and webhooks. In the organization's **Settings → Alerts**,
click **Settings** to manage its integrations (the GitOps Slack app) and its channels, which every
alert of the organization and of its projects can use; projects have no channels of their own.
Each channel has a name and the webhook URL its provider gives you; the URL is stored encrypted and only ever shown masked. **Send test message**
posts an example to check it works. Then pick the channels in the alert, next to its email
recipients: each firing sends one message per channel, and a failing channel never stops the
emails or the other channels.

Adding channels to an alert needs `organization:notifications:update` or
`project:notifications:update`: people reading a channel may have no access to the resource.
Messages leave out sensitive fields. The channel types are generic webhooks, Slack and Google Chat.
Slack channels can only be added once the Slack app is configured (`SLACK_CLIENT_ID` /
`SLACK_CLIENT_SECRET`), and Google Chat channels once `GOOGLE_CHAT_ENABLED=true`; until then the
integration shows as disabled and the type is not offered. Switching an integration off later
keeps its channels but they post nothing, alerts can't pick them, and alerts whose only
destination is one of them are paused; they come back on their own when it is switched on again.

A **webhook** channel posts a versioned JSON body to any public `https` URL, signed with
HMAC-SHA256 in `X-GitOps-Signature`. Its signing secret is shown once when the channel is created
(and when it is rotated; the previous secret keeps signing for 24 hours). Private, loopback,
link-local and cloud metadata addresses are refused, and redirects are never followed. A channel
that fails 20 deliveries in a row disables itself and its creator is emailed. The request format,
retries and how to verify the signature are in [docs/webhooks](docs/webhooks/README.md).

Each channel has a **message language** (Spanish or English, chosen when it is created or edited;
channels created before the setting existed use English): the event, field labels and button of
its messages are written in it.

A **Slack** channel posts a Block Kit message, in the channel's language only, to a Slack Incoming
Webhook: the alert name, a summary when the event has one (`3 critical, 5 high`), where it
happened (**Project** or **Organization**) and the date (in each reader's time zone), for update
events a **Changes** section with each changed field and its **Before** and **New** values (`empty` when there was none),
the remaining event fields and a **View in GitOps** button when `ORIGIN` is set. The webhook decides
the Slack channel, so each GitOps channel posts to one Slack channel.

**Add to Slack (one click).** When the installation has a Slack app configured
(`SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET`), the channel settings show **Add to Slack**: the user
picks the workspace and the channel in Slack and GitOps creates the channel with its webhook, with
nothing to copy. Any workspace can be connected, so each organization uses its own Slack. To set it
up, a GitOps admin opens **GitOps Settings → Slack**, clicks **Create Slack app** (Slack opens with a
prefilled manifest: the `incoming-webhook` and `commands` scopes, the `/gitops` command and this installation's redirect URL,
`<ORIGIN>/notifications/slack/callback`, which must be https), copies the app's **Client ID** and
**Client Secret** into the environment and restarts GitOps. To let workspaces other than the one
that owns the app install it, enable **Public Distribution** in the app's **Manage Distribution**.

**From Slack (`/gitops`).** With the app's **Signing Secret** also set (`SLACK_SIGNING_SECRET`), an
organization admin clicks **Install in Slack** in the organization's channel settings, once per
workspace. Then, in Slack:

1. `/gitops login`: a private link opens GitOps (sign in with your password or Google) to link your
   Slack user to your account. Once per person.
2. `/gitops channel`: a form asks for the configuration's name and message language; **Pick the
   channel in Slack** opens Slack's own channel picker in the browser (the only way Slack issues a
   webhook). GitOps saves the channel in the organization, with its webhook, and posts a test message
   to it. Repeat for every channel (`#devops_ES`, `#devops_FR`…).
3. `/gitops status`: the linked organization, your account and the connected channels.

Alerts are still created in GitOps, where the new channels show up like any other. Every action runs
as the linked GitOps user with the usual permissions (`organization:notifications:create`). Slack
sends the commands to `<ORIGIN>/api/slack/commands` and `/api/slack/interactions`, so the
installation must be reachable from the internet (locally: a tunnel such as cloudflared or ngrok).

**Manually**, without a Slack app in GitOps, create one webhook per Slack channel:

1. In Slack, open [api.slack.com/apps](https://api.slack.com/apps) → **Create New App** → **From
   scratch**, and pick the workspace (or open an app your workspace already uses for this).
2. In the app, go to **Incoming Webhooks**, turn **Activate Incoming Webhooks** on and click **Add
   New Webhook to Workspace**. Choose the channel and allow it.
3. Copy the URL (`https://hooks.slack.com/services/T…/B…/…`) and, in GitOps, add a channel of type
   **Slack** with that URL and a name (usually the Slack channel's, `#security-alerts`). Repeat for
   every Slack channel.
4. When you create or edit an alert, pick **Slack** in **Destinations** and tick the channels that
   should get it (one or several).

Only `https://hooks.slack.com/services/…` URLs are accepted. Slack's 4xx answers (revoked webhook,
archived or deleted channel) are not retried and show as the channel's last error.

A **Google Chat** channel posts a Cards v2 message, in the channel's language, to the Incoming
Webhook of a Google Chat space: a header with the alert name and the summary, where it happened and
the date (UTC), the **Changes** of update events, the remaining event fields and a **View in
GitOps** button when `ORIGIN` is set. The messages of one alert are grouped in a thread of the space
(`threadKey`, falling back to a new thread). Google Chat is off by default: a GitOps admin enables it
for the whole installation with `GOOGLE_CHAT_ENABLED=true` **and** the GitOps app for Google Chat
(below; see **GitOps Settings → Google Chat**) and restarts GitOps. With only the flag, Google Chat
stays disabled, like its integration card. Besides the app, a space can be connected with its
Incoming Webhook:

1. In Google Chat, open the space and click its name → **Apps & integrations** → **Webhooks** →
   **Add webhook**. Give it a name (`GitOps`) and save.
2. Copy the URL (`https://chat.googleapis.com/v1/spaces/…/messages?key=…&token=…`) and, in GitOps,
   add a channel of type **Google Chat** with that URL and a name (usually the space's).
3. When you create or edit an alert, pick **Google Chat** in **Destinations** and tick the channels.

Only `https://chat.googleapis.com/v1/spaces/<space>/messages?key=…&token=…` URLs are accepted.
Google's 4xx answers (deleted webhook or space) are not retried and show as the channel's last
error.

**GitOps app for Google Chat (required).** Google Chat channels need the GitOps app registered
in Google Chat; people then connect spaces with `/gitops channel` or pick them in GitOps, without
copying webhooks.
A GitOps admin sets it up once (needs Google Workspace):

1. In Google Cloud, create a project, enable the **Google Chat API**, configure the OAuth consent
   screen as **Internal** and create a service account (no roles) with a **JSON key**.
2. In **Google Chat API → Configuration**, **before saving it the first time, untick "Build this
   Chat app as a Google Workspace add-on"**: once saved the choice is fixed, and GitOps speaks the
   classic Chat app protocol (an add-on is signed by another account and refused). Then: name and
   avatar, interactive features on, *Join spaces and group conversations*, connection **HTTP
   endpoint URL** `<ORIGIN>/api/google-chat/events`, authentication audience **Project number**,
   and the people or groups who may use it. A project has one Chat app: if it was saved as an
   add-on, use another project.
3. Set `GOOGLE_CHAT_APP_CREDENTIALS` (path to the JSON key, the JSON, or the JSON in base64) and
   `GOOGLE_CHAT_APP_PROJECT_NUMBER`, with `GOOGLE_CHAT_ENABLED=true`, and restart GitOps.
   **GitOps Settings → Google Chat** shows whether it is configured and the endpoint URL.

Then each person:

1. Sends a direct message to the GitOps app in Google Chat and opens the link it answers with, to
   link their Chat user to their GitOps account (once).
2. Adds the GitOps app to the spaces that should get alerts (space name → **Apps & integrations →
   Add apps**).
3. In GitOps, **New channel → Google Chat** lists the spaces where both they and the app are; they
   tick several and click **Connect spaces** (one channel per space).

Or, from the space itself, with the `/gitops` command (register it in **Google Chat API →
Configuration → Commands** as a slash command named `/gitops`, with any command ID):

- `/gitops login`: the link to link your Chat user to your GitOps account.
- `/gitops channel`: a dialog to connect the current space to one of your organizations (name and
  message language); GitOps posts a test message when it is done.
- `/gitops status`: your linked account and where this space is connected.

A space can only be connected by one of its members, checked with Google every time. Removing the
GitOps app from a space disables its channels; adding it back enables them again. Uninstalling the
app altogether does not notify GitOps: its channels fail until they disable themselves.

To try the app locally, expose the dev server through a tunnel (`cloudflared tunnel --url
http://127.0.0.1:5173` with `bun run dev -- --host 127.0.0.1`; `*.trycloudflare.com` is allowed,
other hosts go in `DEV_ALLOWED_HOSTS`), set `ORIGIN` to the tunnel's https URL and use it as the
endpoint URL, and open GitOps through the tunnel too.

### Monitoring

HTTP monitors check a URL (method, headers and body of your choice) every 60 seconds by default and
report it **up**, **degraded** (answered as expected, but slower than the threshold) or **down**. A
monitor can belong to a Code Report service, and the service page lists its monitors. Enable the
**Monitoring** module in the project's **Settings → Overview**; the module adds a dashboard (status
bars, uptime 24 h / 7 d / 30 d / 90 d, latency) and the monitor pages, where **Test** runs the check
once without saving anything.

Header values and the body are stored encrypted and never shown again. Checks may only reach public
addresses unless `MONITORING_ALLOW_PRIVATE_TARGETS=true`. A monitor goes down or degraded after
`confirmations` failing checks in a row (2 by default) and publishes `monitoring.monitor.down`,
`.degraded` and `.recovered`, so alerts can email people about it.

What is stored, and where (see [ADR 0002](docs/adr/0002-http-monitoring.md)):

| Data                                                              | Where                                                        | Volume                                    |
| ----------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------- |
| Monitor configuration                                             | main GitDB (`monitors`), audited                             | one row per monitor                       |
| Incidents (each period down or degraded)                          | metrics GitDB (`monitoring_incidents`), written at once      | one row per status change                 |
| Hourly aggregates (checks, up/degraded/down, latency avg/p95/max) | metrics GitDB (`monitoring_hourly`)                          | 24 rows per monitor and day, kept 30 days |
| Hour in progress                                                  | metrics GitDB (`monitoring_current`), saved every 5 minutes  | one row per monitor                       |
| Daily aggregates                                                  | metrics GitDB (`monitoring_daily`), compacted from old hours | one row per monitor and day               |
| Last checks                                                       | memory only                                                  | 120 per monitor                           |

Uptime is computed from incidents (time-based), so it stays exact after hours are compacted into
days. A crash loses at most one flush of hourly counters and the recent checks, never an incident.
Set `MONITORING_GITDB_REPOSITORY_URL` to keep metrics in their own repository (recommended: the main
history stays clean and the metrics repository can be squashed or recreated); without it they go to
the main repository and are hidden from the audit views.

**Workers.** The server keeps the schedule in memory and hands due checks to workers through
leases. By default an embedded worker runs inside the server. To scale out, run dedicated workers
anywhere that reaches the server over the private network; they are stateless, need no database,
and each check runs once whatever the number of workers:

```bash
# on the server
MONITORING_WORKER_TOKEN=<long random secret>
MONITORING_INTERNAL_HOSTS=gitops.railway.internal:3000   # optional: refuse the public domain
MONITORING_EMBEDDED_WORKER=false                          # optional: only dedicated workers

# each worker (same Docker image, start command `bun run worker`)
MONITORING_API_URL=http://gitops.railway.internal:3000
MONITORING_WORKER_TOKEN=<same secret>
MONITORING_WORKER_REGION=eu-west          # optional label, shown on the dashboard
MONITORING_WORKER_CONCURRENCY=50          # checks in flight per worker
MONITORING_CHECK_LOGS=false               # optional: stop logging every check (default on)
```

Every worker, embedded or dedicated, logs each finished check (monitor, method and URL without the
query string, status, HTTP code, latency, cause): `info` when up, `warn` when degraded or down.
`MONITORING_CHECK_LOGS=false` turns it off.

The worker API is `POST /api/internal/monitoring/lease` and `POST /api/internal/monitoring/results`;
it does not exist without `MONITORING_WORKER_TOKEN`.

### Email

Invitations, password resets, alerts and access notices are sent by SMTP:

| Variable | Default | |
|---|---|---|
| `NOTIFICATION_SMTP_HOST` | — | Required to send email |
| `NOTIFICATION_SMTP_FROM` | — | Required, sender address |
| `NOTIFICATION_SMTP_FROM_NAME` | — | Sender display name |
| `NOTIFICATION_SMTP_PORT` | `587` | `465` turns TLS on by default |
| `NOTIFICATION_SMTP_SECURE` | port-based | Force TLS on or off |
| `NOTIFICATION_SMTP_USER` / `NOTIFICATION_SMTP_PASSWORD` | — | Set both or neither |
| `NOTIFICATION_SMTP_REJECT_UNAUTHORIZED` | `true` | `false` only for self-signed test servers |
| `ORIGIN` | — | Public URL; links in emails are absolute. Without it emails have no links |

Without SMTP nothing breaks: alerts are kept, the alert pages show a warning and the server logs
it once at startup. Alert and notice emails go through an in-process queue (3 at a time) that
retries network errors and temporary SMTP replies (4 attempts: 1 s, 4 s, 16 s) and is drained for
up to 10 s on shutdown; invitations and password resets are sent directly because their links carry
tokens. Emails are in the recipient's language when known, English otherwise.

To try them locally, start [Mailpit](https://mailpit.axllent.org/) with
`docker compose --profile mail up mailpit`, set `NOTIFICATION_SMTP_HOST=localhost`,
`NOTIFICATION_SMTP_PORT=1025` and `NOTIFICATION_SMTP_FROM=gitops@localhost`, and open
http://localhost:8025.

## Development

```bash
bun run check
bun run lint
bun run test
bun run format:check
```

Use `bun run test` for the Vitest suite. For end-to-end tests, install Playwright's Chromium
browser once with `bunx playwright install chromium`, then run `bun run test:e2e`.

## Contributing

Contributions of code, tests, documentation, accessibility improvements, bug reports, and
product feedback are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a
pull request.

- Report reproducible defects with the [bug report template](.github/ISSUE_TEMPLATE/bug_report.md).
- Propose product changes with the [feature request template](.github/ISSUE_TEMPLATE/feature_request.md).
- Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).
- Follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

GitOps is released under the [Elastic License 2.0](license.md).


