import {
  bool,
  defineRelations,
  double,
  entity,
  integer,
  json,
  text,
  timestamp,
  uuid,
} from '@getgitops/gitdb';

export const UserEntity = entity('users', {
  id: uuid().primaryKey(),
  username: text().notNull(),
  email: text(),
  passwordHash: text().notNull(),
  roleId: uuid().notNull(),
  status: text().notNull().default('active'),
  invitationTokenHash: text(),
  invitationExpiresAt: timestamp(),
  passwordResetTokenHash: text(),
  passwordResetExpiresAt: timestamp(),
  authProviders: json()
    .notNull()
    .$defaultFn(() => []),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  lastLoginAt: timestamp(),
  disabled: bool().notNull().default(false),
});

export const RoleEntity = entity('roles', {
  id: uuid().primaryKey(),
  slug: text().notNull(),
  name: text().notNull(),
  scope: text().notNull().default('cluster'),
  organizationId: uuid().$defaultFn(() => null),
  projectId: uuid().$defaultFn(() => null),
  permissions: json()
    .notNull()
    .$defaultFn(() => []),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// exactly one of `userId` (personal key) or `projectId` (machine-to-machine project key) is set;
// `roleId` is only meaningful for project keys and points to a project-scoped role
export const ApiKeyEntity = entity('api_keys', {
  id: uuid().primaryKey(),
  userId: uuid().notNull(),
  projectId: uuid().$defaultFn(() => null),
  roleId: uuid(),
  createdByUserId: uuid(),
  name: text().notNull(),
  keyPrefix: text().notNull(),
  keyHash: text().notNull(),
  expiresAt: timestamp(),
  lastUsedAt: timestamp(),
  revokedAt: timestamp(),
  /** Última vez que se regeneró el secreto de la clave; null si nunca se ha rotado. */
  rotatedAt: timestamp(),
  /** Para qué superficie es la clave: 'api' (por defecto) o 'mcp' (agentes IA, siempre personal, sin vault). Las filas antiguas sin el campo cuentan como 'api'. */
  audience: text().default('api'),
  /** Cliente OAuth (ADR 0006) que obtuvo esta clave; null = clave manual. Las filas antiguas sin el campo son manuales. */
  oauthClientId: text(),
  /** sha256 del refresh token de una clave OAuth (nunca el token). */
  refreshHash: text(),
  /** Caducidad del refresh token de una clave OAuth (ventana deslizante). */
  refreshExpiresAt: timestamp(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// clientes OAuth públicos registrados dinámicamente (RFC 7591, ADR 0006)
export const OAuthClientEntity = entity('oauth_clients', {
  id: uuid().primaryKey(),
  /** Identificador público (`goc_…`) que el cliente envía como client_id. */
  clientId: text().notNull(),
  clientName: text().notNull(),
  redirectUris: json()
    .notNull()
    .$defaultFn(() => []),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  lastUsedAt: timestamp(),
});

export const UserAccessEntity = entity('user_access', {
  id: uuid().primaryKey(),
  userId: uuid().notNull(),
  roleId: uuid().notNull(),
  scope: text().notNull(),
  organizationId: uuid().$defaultFn(() => null),
  projectId: uuid().$defaultFn(() => null),
  status: text().notNull().default('active'),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// singleton row (fixed id), holds cluster-wide feature toggles such as self-service registration
export const ClusterSettingsEntity = entity('cluster_settings', {
  id: uuid().primaryKey(),
  registrationEnabled: bool().notNull().default(false),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const relations = defineRelations();

relations.for(UserEntity, ({ one, many }) => ({
  role: one(RoleEntity, { fields: ['roleId'], references: ['id'] }),
  apiKeys: many(ApiKeyEntity, { fields: ['id'], references: ['userId'] }),
  access: many(UserAccessEntity, { fields: ['id'], references: ['userId'] }),
}));

relations.for(ApiKeyEntity, ({ one }) => ({
  user: one(UserEntity, { fields: ['userId'], references: ['id'] }),
}));

export const OrganizationEntity = entity('organizations', {
  id: uuid().primaryKey(),
  slug: text().notNull(),
  name: text().notNull(),
  description: text(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const ProjectEntity = entity('projects', {
  id: uuid().primaryKey(),
  organizationId: uuid().notNull(),
  slug: text().notNull(),
  name: text().notNull(),
  description: text(),
  status: text().notNull().default('active'),
  modules: json()
    .notNull()
    .$defaultFn(() => ({ vault: true, codereport: true, stateiac: true })),
  settings: json()
    .notNull()
    .$defaultFn(() => ({ 'code-report': {} })),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const CodeReportServiceEntity = entity('code_report_services', {
  id: uuid().primaryKey(),
  projectId: uuid().notNull(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  description: text(),
  tags: json()
    .notNull()
    .$defaultFn(() => []),
  tools: json()
    .notNull()
    .$defaultFn(() => ['trivy']),
  // `{ provider, connectionId, repositoryId }` when the service was created from a connected
  // repository (docs/adr/0007-repo-discovery.md); null for CLI-only services
  source: json(),
  // `{ autoAnalyze, branches }` overrides the organization defaults for analysis on push
  // (`git_provider_settings`); null inherits them. The service's tools stay in `tools`.
  analysisSettings: json(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const CodeReportAnalysisEntity = entity('code_report_analyses', {
  id: uuid().primaryKey(),
  serviceId: uuid().notNull(),
  tool: text().notNull(),
  status: text().notNull().default('in_progress'),
  // LEGACY: the raw scanner output used to live here (megabytes per row). New rows never fill it
  // (it goes to `code_report_analysis_results`); it is only read from rows not yet migrated
  result: json(),
  // counts of the result (vulnerabilities by severity, secrets, components…), see
  // `StoredAnalysisSummary`: what lists, dashboards and trends read instead of the result
  summary: json(),
  // compliance report evaluated when the analysis is completed
  securityPolicies: json(),
  error: text(),
  gitInfo: json(),
  // what started it: push | manual | initial_sync (analysis queue) or ci (CLI / Action); null = legacy
  trigger: text(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// The raw output of one analysis (Trivy / Syft / Gitleaks JSON), gzip + base64 in `data`. Its own
// table (and optionally its own repository, CODE_REPORT_RESULTS_GITDB_*) because each write
// rewrites the whole table file. Only the N latest results of each service and tool are kept
export const CodeReportAnalysisResultEntity = entity('code_report_analysis_results', {
  analysisId: uuid().primaryKey(),
  serviceId: uuid().notNull(),
  tool: text().notNull(),
  // how `data` is encoded; only 'gzip-base64' today
  encoding: text().notNull(),
  // the result as JSON, gzip-compressed and base64-encoded
  data: text().notNull(),
  // size of the uncompressed JSON, in bytes
  rawBytes: integer().notNull(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const CodeReportSecurityPolicyEntity = entity('code_report_security_policies', {
  id: uuid().primaryKey(),
  projectId: uuid().notNull(),
  slug: text().notNull(),
  name: text().notNull(),
  description: text(),
  // vulnerabilities | license | code_coverage | secrets
  type: text().notNull().default('vulnerabilities'),
  enabled: bool().notNull().default(true),
  // warn | block
  enforcement: text().notNull().default('warn'),
  // { mode: 'all' | 'services' | 'tags', services: string[], tags: string[] }
  scope: json()
    .notNull()
    .$defaultFn(() => ({ mode: 'all', services: [], tags: [] })),
  // type-specific configuration, see #lib/code-report/security-policy
  rules: json()
    .notNull()
    .$defaultFn(() => ({})),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// HTTP monitor configuration (main GitDB: rarely written, audited). `secrets` is the encrypted
// JSON of the header values and the body (`#modules/monitoring` crypto); `headerNames` lists the
// header names only, so the UI can show them without decrypting anything
export const MonitorEntity = entity('monitors', {
  id: uuid().primaryKey(),
  projectId: uuid().notNull(),
  // optional code_report_services row of the same project the monitor checks
  serviceId: uuid().$defaultFn(() => null),
  name: text().notNull(),
  url: text().notNull(),
  method: text().notNull().default('GET'),
  headerNames: json()
    .notNull()
    .$defaultFn(() => []),
  secrets: text(),
  intervalSeconds: integer().notNull().default(60),
  timeoutMs: integer().notNull().default(10000),
  expectedStatus: text().notNull().default('200-299'),
  degradedThresholdMs: integer().notNull().default(2000),
  // consecutive failing checks before the monitor is reported down/degraded
  confirmations: integer().notNull().default(2),
  followRedirects: bool().notNull().default(true),
  enabled: bool().notNull().default(true),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// Monitoring metrics (`monitoring_*`): written by the monitoring runtime to
// MONITORING_GITDB_REPOSITORY_URL, or to the main repository when it is not set. Never one row
// per check: incidents on every status change, hourly aggregates, and one row per day once an hour
// is older than the retention window. The audit views skip these tables.

// a period a monitor was down or degraded; `endedAt` null while it is still open
export const MonitoringIncidentEntity = entity('monitoring_incidents', {
  id: uuid().primaryKey(),
  monitorId: uuid().notNull(),
  projectId: uuid().notNull(),
  status: text().notNull(),
  cause: text(),
  httpStatus: integer(),
  error: text(),
  startedAt: timestamp().notNull(),
  endedAt: timestamp(),
  failedChecks: integer().notNull().default(0),
});

const aggregateColumns = () => ({
  monitorId: uuid().notNull(),
  projectId: uuid().notNull(),
  total: integer().notNull().default(0),
  up: integer().notNull().default(0),
  degraded: integer().notNull().default(0),
  down: integer().notNull().default(0),
  latencyAvg: integer(),
  latencyP95: integer(),
  latencyMax: integer(),
});

// one row per monitor and closed hour (`hour`: ISO start of the hour, UTC)
export const MonitoringHourlyEntity = entity('monitoring_hourly', {
  id: text().primaryKey(),
  hour: timestamp().notNull(),
  ...aggregateColumns(),
});

// the hour in progress, one row per monitor, rewritten on every flush (MONITORING_FLUSH_SECONDS);
// `latencies` keeps the samples so the p95 survives a restart
export const MonitoringCurrentEntity = entity('monitoring_current', {
  id: uuid().primaryKey(),
  hour: timestamp().notNull(),
  latencies: json()
    .notNull()
    .$defaultFn(() => []),
  lastCheck: json(),
  ...aggregateColumns(),
});

// one row per monitor and day (`day`: YYYY-MM-DD, UTC), compacted from hours past the retention
export const MonitoringDailyEntity = entity('monitoring_daily', {
  id: text().primaryKey(),
  day: text().notNull(),
  ...aggregateColumns(),
});

export const VaultEnvironmentEntity = entity('vault_environments', {
  id: uuid().primaryKey(),
  projectId: uuid().notNull(),
  slug: text().notNull(),
  name: text().notNull(),
  description: text(),
  order: integer()
    .notNull()
    .$defaultFn(() => 0),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const VaultFolderEntity = entity('vault_folders', {
  id: uuid().primaryKey(),
  projectId: uuid().notNull(),
  parentFolderId: uuid().$defaultFn(() => null),
  linkedFolderId: uuid().$defaultFn(() => null),
  name: text().notNull(),
  path: text().notNull(),
  description: text(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const VaultSecretEntity = entity('vault_secrets', {
  id: uuid().primaryKey(),
  projectId: uuid().notNull(),
  folderId: uuid().$defaultFn(() => null),
  key: text().notNull(),
  description: text(),
  values: json()
    .notNull()
    .$defaultFn(() => ({})),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const VaultSettingsEntity = entity('vault_settings', {
  id: uuid().primaryKey(),
  projectId: uuid().notNull(),
  capitalizeSecrets: bool()
    .notNull()
    .$defaultFn(() => true),
  encryptionProvider: text()
    .notNull()
    .$defaultFn(() => 'gitops_kms'),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// alert on one event type (#79): `projectId` is null for organization alerts, which cover every
// project of the organization; `conditions` filter on catalog fields (`#lib/events/catalog`)
export const AlertEntity = entity('alerts', {
  id: uuid().primaryKey(),
  name: text().notNull(),
  description: text(),
  enabled: bool().notNull().default(true),
  scope: text().notNull(),
  organizationId: uuid().notNull(),
  projectId: uuid().$defaultFn(() => null),
  eventType: text().notNull(),
  match: text().notNull().default('all'),
  conditions: json()
    .notNull()
    .$defaultFn(() => []),
  recipients: json().notNull(),
  channels: json()
    .notNull()
    .$defaultFn(() => ['mail']),
  throttleMinutes: integer().notNull().default(0),
  createdByUserId: uuid().notNull(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const NotificationSettingsEntity = entity('notification_settings', {
  id: uuid().primaryKey(),
  organizationId: uuid().notNull(),
  allowedExternalEmailDomains: json()
    .notNull()
    .$defaultFn(() => []),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const ExternalRecipientEntity = entity('external_recipients', {
  id: uuid().primaryKey(),
  organizationId: uuid().notNull(),
  email: text().notNull(),
  status: text().notNull().default('pending'),
  verifiedAt: timestamp(),
  unsubscribedAt: timestamp(),
  blockedAt: timestamp(),
  verificationTokenHash: text(),
  verificationExpiresAt: timestamp(),
  lastVerificationSentAt: timestamp(),
  unsubscribeVersion: integer().notNull().default(0),
  createdByUserId: uuid().notNull(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const NotificationChannelEntity = entity('notification_channels', {
  id: uuid().primaryKey(),
  type: text().notNull(),
  name: text().notNull(),
  scope: text().notNull(),
  organizationId: uuid().notNull(),
  projectId: uuid().$defaultFn(() => null),
  webhookUrl: text().notNull(),
  locale: text(),
  enabled: bool().notNull().default(true),
  createdByUserId: uuid().notNull(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  lastDeliveryAt: timestamp(),
  lastError: text(),
  /** Signing secret of signed types (`webhook`), encrypted like `webhookUrl`. */
  signingSecret: text(),
  /** Previous signing secret, still used to sign until `previousSecretExpiresAt` (rotation). */
  previousSigningSecret: text(),
  previousSecretExpiresAt: timestamp(),
  /** Definitive delivery failures in a row; the channel disables itself at the limit. */
  consecutiveFailures: integer().notNull().default(0),
  /** Why the platform disabled it (`failures`); `null` when enabled or disabled by a person. */
  disabledReason: text(),
});

/**
 * A Slack workspace where the GitOps app (and its `/gitops` command) is installed, linked to the
 * organization it was installed from. One row per workspace (`teamId`).
 */
export const SlackWorkspaceEntity = entity('slack_workspaces', {
  id: uuid().primaryKey(),
  teamId: text().notNull(),
  teamName: text().notNull(),
  organizationId: uuid().notNull(),
  /** The app's bot token (scopes `commands`, `incoming-webhook`), encrypted; opens the forms. */
  botToken: text().notNull(),
  /** Language of the command replies (`es` | `en`). */
  locale: text(),
  installedByUserId: uuid().notNull(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});
// State IaC (docs/adr/0003-state-iac.md): only configuration, the states stay in the buckets
export const StateBackendEntity = entity('state_backends', {
  id: uuid().primaryKey(),
  organizationId: uuid().notNull(),
  name: text().notNull(),
  engine: text().notNull().default('pulumi'),
  provider: text().notNull(),
  bucket: text().notNull(),
  prefix: text(),
  region: text(),
  endpoint: text(),
  forcePathStyle: bool().notNull().default(false),
  auth: text().notNull().default('ambient'),
  // encrypted JSON (GITDB_ENCRYPTION_KEY, AAD = backend id): never returned by the API
  credentials: text(),
  enabled: bool().notNull().default(true),
  lastScanAt: timestamp(),
  lastError: text(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const StateBindingEntity = entity('state_bindings', {
  id: uuid().primaryKey(),
  organizationId: uuid().notNull(),
  backendId: uuid().notNull(),
  pulumiProject: text().notNull(),
  stacks: json()
    .notNull()
    .$defaultFn(() => []),
  projectId: uuid().notNull(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// Git provider connections (docs/adr/0007-repo-discovery.md): one row per GitHub App installation
// (later one Bitbucket workspace or GitLab group). `(provider, externalId)` is unique across
// organizations; the service enforces it. No secret is stored: tokens are minted on demand.
export const GitConnectionEntity = entity('git_connections', {
  id: uuid().primaryKey(),
  organizationId: uuid().notNull(),
  provider: text().notNull(),
  name: text().notNull(),
  // the provider's stable installation id
  externalId: text().notNull(),
  accountLogin: text().notNull(),
  // organization | user
  accountType: text().notNull().default('organization'),
  // all | selected
  repositorySelection: text().notNull().default('selected'),
  // active | suspended | removed
  status: text().notNull().default('active'),
  createdBy: uuid().notNull(),
  lastSyncedAt: timestamp(),
  // short code (`installation_not_found`, `rate_limited`…), never the provider's message
  lastError: text(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// Repository catalog of an organization (docs/adr/0007-repo-discovery.md): what its connections
// can access. `(connectionId, externalId)` is unique, enforced by the service. `status` is
// available | assigned | disconnected; an assigned repository has its project and service.
export const GitRepositoryEntity = entity('git_repositories', {
  id: uuid().primaryKey(),
  organizationId: uuid().notNull(),
  connectionId: uuid().notNull(),
  provider: text().notNull(),
  // the provider's stable id, never the name
  externalId: text().notNull(),
  fullName: text().notNull(),
  name: text().notNull(),
  owner: text().notNull(),
  defaultBranch: text().notNull(),
  private: bool().notNull().default(false),
  archived: bool().notNull().default(false),
  htmlUrl: text().notNull().default(''),
  status: text().notNull().default('available'),
  projectId: uuid(),
  serviceId: uuid(),
  lastSyncedAt: timestamp(),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// Analysis defaults of an organization (docs/adr/0007-repo-discovery.md), one row per organization
// (`organizationId` unique, kept by the service). No row = built-in defaults, nothing is written on
// read. `branches` are glob patterns (empty = the repository's default branch).
export const GitProviderSettingsEntity = entity('git_provider_settings', {
  id: uuid().primaryKey(),
  organizationId: uuid().notNull(),
  branches: json()
    .notNull()
    .$defaultFn(() => []),
  tools: json()
    .notNull()
    .$defaultFn(() => ['trivy', 'syft', 'gitleaks']),
  createdAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// CVE feed (`cve_*`). `cve_watchlists` is organization configuration and always lives in the main
// repository; the three feed tables go to CVE_FEED_GITDB_REPOSITORY_URL when it is set. Never the
// whole feed: only advisories that match a watched technology, pass the filter and are within the
// retention window (docs/adr/0004-cve-feed.md).

export const CveWatchlistEntity = entity('cve_watchlists', {
  id: uuid().primaryKey(),
  organizationId: uuid().notNull().unique(),
  // { technologyId, custom?, label?, minSeverity?, versions?, addedAt }[]
  technologies: json()
    .notNull()
    .$defaultFn(() => []),
  minSeverity: text().notNull().default('high'),
  includeKev: bool().notNull().default(true),
  updatedAt: timestamp()
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedBy: uuid(),
});

// global, trimmed advisories (summary and details are cut, no raw payloads)
export const CveAdvisoryEntity = entity('cve_advisories', {
  id: text().primaryKey(),
  aliases: json()
    .notNull()
    .$defaultFn(() => []),
  title: text().notNull(),
  summary: text().notNull().default(''),
  details: text().notNull().default(''),
  severity: text().notNull().default('unknown'),
  cvssScore: double(),
  cvssVector: text(),
  cwe: json()
    .notNull()
    .$defaultFn(() => []),
  technologyIds: json()
    .notNull()
    .$defaultFn(() => []),
  affected: json()
    .notNull()
    .$defaultFn(() => []),
  fixedVersions: json()
    .notNull()
    .$defaultFn(() => []),
  references: json()
    .notNull()
    .$defaultFn(() => []),
  sources: json()
    .notNull()
    .$defaultFn(() => []),
  publishedAt: timestamp(),
  modifiedAt: timestamp().notNull(),
  kev: bool().notNull().default(false),
  kevAddedAt: text(),
  epssScore: double(),
  epssPercentile: double(),
  epssUpdatedAt: timestamp(),
  // hash of the normalized content: an unchanged advisory is never rewritten
  fingerprint: text().notNull(),
  firstSeenAt: timestamp().notNull(),
  updatedAt: timestamp().notNull(),
});

// one row per source (`osv`, `nvd`, `kev`, `epss`) plus the `lock` (lease) and `run` rows
export const CveFeedStateEntity = entity('cve_feed_state', {
  id: text().primaryKey(),
  // source-specific JSON (OSV: ids rejected by the filter; NVD: last end date per CPE)
  cursor: json(),
  etag: text(),
  lastModifiedHeader: text(),
  lastRunAt: timestamp(),
  lastSuccessAt: timestamp(),
  lastError: text(),
  lastErrorAt: timestamp(),
  itemsLastRun: integer(),
  // `lock` row
  holder: text(),
  acquiredAt: timestamp(),
  expiresAt: timestamp(),
  // `run` row
  requestedAt: timestamp(),
  handledRequestedAt: timestamp(),
  lastDurationMs: integer(),
  // technologyId -> ISO date of its silent backfill
  backfilledTechnologies: json(),
});

// dedup of the events: written (and awaited) BEFORE the event is published
export const CveOrgMatchEntity = entity('cve_org_matches', {
  id: text().primaryKey(),
  organizationId: uuid().notNull(),
  cveId: text().notNull(),
  technologyId: text().notNull(),
  firstSeenAt: timestamp().notNull(),
  // { published?, escalated?: { severity, kev, epssOver }, fix_available?, affects_project?: string[] }
  notified: json()
    .notNull()
    .$defaultFn(() => ({})),
  silent: bool().notNull().default(false),
});

relations.for(ProjectEntity, ({ one, many }) => ({
  roles: many(RoleEntity, { fields: ['id'], references: ['projectId'] }),
  organization: one(OrganizationEntity, { fields: ['organizationId'], references: ['id'] }),
  access: many(UserAccessEntity, { fields: ['id'], references: ['projectId'] }),
  codeReportServices: many(CodeReportServiceEntity, {
    fields: ['id'],
    references: ['projectId'],
  }),
  codeReportSecurityPolicies: many(CodeReportSecurityPolicyEntity, {
    fields: ['id'],
    references: ['projectId'],
  }),
  vaultEnvironments: many(VaultEnvironmentEntity, { fields: ['id'], references: ['projectId'] }),
  vaultFolders: many(VaultFolderEntity, { fields: ['id'], references: ['projectId'] }),
  vaultSecrets: many(VaultSecretEntity, { fields: ['id'], references: ['projectId'] }),
  vaultSettings: many(VaultSettingsEntity, { fields: ['id'], references: ['projectId'] }),
}));

relations.for(CodeReportSecurityPolicyEntity, ({ one }) => ({
  project: one(ProjectEntity, { fields: ['projectId'], references: ['id'] }),
}));

relations.for(VaultEnvironmentEntity, ({ one }) => ({
  project: one(ProjectEntity, { fields: ['projectId'], references: ['id'] }),
}));

relations.for(VaultFolderEntity, ({ one, many }) => ({
  project: one(ProjectEntity, { fields: ['projectId'], references: ['id'] }),
  parent: one(VaultFolderEntity, { fields: ['parentFolderId'], references: ['id'] }),
  linkedFolder: one(VaultFolderEntity, { fields: ['linkedFolderId'], references: ['id'] }),
  children: many(VaultFolderEntity, { fields: ['id'], references: ['parentFolderId'] }),
  secrets: many(VaultSecretEntity, { fields: ['id'], references: ['folderId'] }),
}));

relations.for(VaultSecretEntity, ({ one }) => ({
  project: one(ProjectEntity, { fields: ['projectId'], references: ['id'] }),
  folder: one(VaultFolderEntity, { fields: ['folderId'], references: ['id'] }),
}));

relations.for(VaultSettingsEntity, ({ one }) => ({
  project: one(ProjectEntity, { fields: ['projectId'], references: ['id'] }),
}));

relations.for(CodeReportServiceEntity, ({ one, many }) => ({
  project: one(ProjectEntity, { fields: ['projectId'], references: ['id'] }),
  analyses: many(CodeReportAnalysisEntity, { fields: ['id'], references: ['serviceId'] }),
}));

relations.for(MonitorEntity, ({ one }) => ({
  project: one(ProjectEntity, { fields: ['projectId'], references: ['id'] }),
  service: one(CodeReportServiceEntity, { fields: ['serviceId'], references: ['id'] }),
}));

relations.for(CodeReportAnalysisEntity, ({ one }) => ({
  service: one(CodeReportServiceEntity, { fields: ['serviceId'], references: ['id'] }),
}));

relations.for(RoleEntity, ({ one, many }) => ({
  organization: one(OrganizationEntity, { fields: ['organizationId'], references: ['id'] }),
  project: one(ProjectEntity, { fields: ['projectId'], references: ['id'] }),
  access: many(UserAccessEntity, { fields: ['id'], references: ['roleId'] }),
}));

relations.for(UserAccessEntity, ({ one }) => ({
  user: one(UserEntity, { fields: ['userId'], references: ['id'] }),
  role: one(RoleEntity, { fields: ['roleId'], references: ['id'] }),
  organization: one(OrganizationEntity, { fields: ['organizationId'], references: ['id'] }),
  project: one(ProjectEntity, { fields: ['projectId'], references: ['id'] }),
}));

relations.for(OrganizationEntity, ({ many }) => ({
  projects: many(ProjectEntity, { fields: ['id'], references: ['organizationId'] }),
  roles: many(RoleEntity, { fields: ['id'], references: ['organizationId'] }),
  access: many(UserAccessEntity, { fields: ['id'], references: ['organizationId'] }),
}));
