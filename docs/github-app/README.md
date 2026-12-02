# GitHub App

GitOps discovers and analyzes repositories through a GitHub App (design in
`docs/adr/0007-repo-discovery.md`). `manifest.json` is the App definition in the
[GitHub App Manifest](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)
format. Permissions: `Contents: read` and `Metadata: read`. Events: `push` and `repository`
(`installation` and `installation_repositories` always reach Apps).

## Create the App

1. Copy `manifest.json` and replace every `https://cloud.getgitops.com` with your `ORIGIN`
   (`http://localhost:3000` in dev; GitHub accepts it for callback URLs, but webhooks need a public
   tunnel such as cloudflared or ngrok, so use the tunnel URL as `ORIGIN`). Use a different `name`
   per environment (GitHub App names are unique): `GitOps Dev`, `GitOps`, `Acme GitOps`.
2. Register it: send the manifest with the form at
   `https://github.com/settings/apps/new` (or `https://github.com/organizations/<org>/settings/apps/new`
   for an organization), or create the App by hand using the same values.
3. In the App settings, make sure **Request user authorization (OAuth) during installation** is
   enabled, **Setup URL** is `<ORIGIN>/integrations/github/setup` with **Redirect on update**
   checked, and the **Callback URL** is the same URL. Without it GitOps cannot verify who installs.
4. Generate a **client secret** and a **private key** (`.pem`) and a **webhook secret**
   (any long random string, also set in the App's webhook section).
5. Copy the values to `.env` (see `.env.example`):

| Variable                    | Where to find it                            |
| --------------------------- | ------------------------------------------- |
| `GITHUB_APP_ID`             | App settings, "App ID" (numeric)            |
| `GITHUB_APP_SLUG`           | the App's URL: `github.com/apps/<slug>`     |
| `GITHUB_APP_CLIENT_ID`      | App settings, "Client ID"                   |
| `GITHUB_APP_CLIENT_SECRET`  | generated client secret                     |
| `GITHUB_APP_PRIVATE_KEY`    | the `.pem` contents (`\n` escapes accepted) |
| `GITHUB_APP_WEBHOOK_SECRET` | the webhook secret from step 4              |

If any is missing or invalid the integration stays disabled and the reason is logged once.

## Self-hosting

Create your own App (it can be private: change `public` to `false` in the manifest) with
`ORIGIN` as your instance's public URL, so GitHub can reach `/api/integrations/github/webhook`.
`GITHUB_API_URL` and `GITHUB_WEB_URL` default to github.com; GitHub Enterprise Server is out of
scope for now.
