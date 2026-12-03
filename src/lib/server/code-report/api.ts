/**
 * Read-only public API for discovery and Code Report (#125): projects the caller can read,
 * services with the summary of their last analysis, the report of one service and its CVEs.
 * Permission-first: what the caller cannot read answers 404 (its existence is not revealed),
 * 403 only when the project is readable but the concrete action is not. Handlers stay thin.
 */
import { codeReportAnalysisService, codeReportService } from '#modules/code-report';
import { cveFeedQueryService } from '#modules/cve-feed';
import { monitorService, monitoringRuntime } from '#modules/monitoring';
import { organizationService } from '#modules/organization';
import { projectService } from '#modules/projects';
import {
  badRequest,
  callerCan,
  forbidden,
  list,
  notFound,
  ok,
  paginate,
  parsePagination,
  type ApiLocals,
} from '#lib/server/api';
import {
  emptyAnalysisSummary,
  extractVulnerabilities,
  type AnalysisSummary,
  type VulnerabilityFinding,
} from '#lib/code-report/analysis-summary';
import type { PermissionGrant } from '#lib/permissions';

type Severity = VulnerabilityFinding['severity'];

const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'unknown'];
const SEVERITY_RANK: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  unknown: 0,
};
const TITLE_MAX = 300;
const MAX_FAILED_RULES = 50;

type ProjectRecord = Awaited<ReturnType<typeof projectService.getProject>>;
type AnalysisRecord = Awaited<ReturnType<typeof codeReportAnalysisService.getById>>;

const trim = (value: string, max = TITLE_MAX) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

const projectContext = (project: { id: string; organization?: { id: string } | null }) => ({
  scope: 'project' as const,
  projectId: project.id,
  organizationId: project.organization?.id,
});

const enabledModules = (modules: Record<string, boolean> | null | undefined) =>
  Object.entries(modules ?? {})
    .filter(([, enabled]) => enabled)
    .map(([name]) => name)
    .sort();

// ---------------------------------------------------------------------------------------------
// GET /api/projects

export async function listProjectsApi(locals: ApiLocals, url: URL): Promise<Response> {
  const page = parsePagination(url);
  if (!page.ok) return page.response;

  const organizationId = url.searchParams.get('organizationId')?.trim() || null;
  let projects: ProjectRecord[];
  if (organizationId) {
    const organization = await organizationService
      .getOrganization(organizationId)
      .catch(() => null);
    if (!organization) return notFound('Organization not found');
    projects = await projectService.listProjectsByOrganization(organizationId);
  } else {
    projects = await projectService.listProjects();
  }

  const readable = (
    await Promise.all(
      projects.map(async (project) =>
        (await callerCan(locals, 'project:project:read', projectContext(project))) ? project : null,
      ),
    )
  ).filter((project): project is ProjectRecord => project !== null);

  if (organizationId && readable.length === 0) {
    // an organization with nothing readable in it is only visible to those who can list its projects
    const canListProjects = await callerCan(locals, 'organization:projects:read', {
      scope: 'organization',
      organizationId,
    });
    if (!canListProjects) return notFound('Organization not found');
  }

  const items = readable
    .filter((project) => project.organization)
    .map((project) => ({
      id: project.id,
      slug: project.slug,
      name: project.name,
      organization: {
        id: project.organization!.id,
        slug: project.organization!.slug,
        name: project.organization!.name,
      },
      modules: enabledModules(project.modules as unknown as Record<string, boolean>),
    }))
    .sort(
      (a, b) =>
        a.organization.slug.localeCompare(b.organization.slug) ||
        (a.slug ?? '').localeCompare(b.slug ?? '') ||
        a.id.localeCompare(b.id),
    );

  const { items: pageItems, nextCursor } = paginate(items, page);
  return list(pageItems, nextCursor);
}

// ---------------------------------------------------------------------------------------------
// access helpers

type Access<T> = { ok: true; project: ProjectRecord } & T;
type Denied = { ok: false; response: Response };

/**
 * The project, once the caller holds `permission` on it. Nonexistent or unreadable project: 404;
 * readable project but not this action: 403.
 */
async function authorizeProject(
  locals: ApiLocals,
  projectId: string,
  permission: PermissionGrant,
): Promise<Access<object> | Denied> {
  const project = await projectService.getProject(projectId).catch(() => null);
  if (!project) return { ok: false, response: notFound('Project not found') };
  const context = projectContext(project);
  if (await callerCan(locals, permission, context)) return { ok: true, project };
  const visible = await Promise.all(
    (
      [
        'project:project:read',
        'project:codereport:reports:read',
        'project:codereport:vulnerabilities:read',
      ] as const
    ).map((candidate) => callerCan(locals, candidate, context)),
  );
  return {
    ok: false,
    response: visible.some(Boolean) ? forbidden() : notFound('Project not found'),
  };
}

type ServiceRecord = Awaited<ReturnType<typeof codeReportService.getById>>;

async function authorizeService(
  locals: ApiLocals,
  serviceId: string,
  permission: PermissionGrant,
): Promise<(Access<object> & { service: ServiceRecord }) | Denied> {
  const service = await codeReportService.getById(serviceId).catch(() => null);
  if (!service) return { ok: false, response: notFound('Service not found') };
  const access = await authorizeProject(locals, service.projectId, permission);
  if (!access.ok) {
    // keep the 404 wording of a service, not of its project
    return access.response.status === 404
      ? { ok: false, response: notFound('Service not found') }
      : access;
  }
  return { ...access, service };
}

// ---------------------------------------------------------------------------------------------
// analysis summary

type Latest = {
  analysis: AnalysisRecord;
  summary: AnalysisSummary;
} | null;

async function latestCompleted(serviceId: string): Promise<Latest> {
  const { trivy } = await codeReportAnalysisService.getLatestByTool(serviceId, ['trivy']);
  if (!trivy || trivy.status !== 'completed') return null;
  // the counts come from the stored summary: the raw result is not read just to list services
  return { analysis: trivy as AnalysisRecord, summary: trivy.summary ?? emptyAnalysisSummary() };
}

const dateOf = (value: unknown): string | null =>
  value ? new Date(value as string | number | Date).toISOString() : null;

/** `true`/`false` when policies were evaluated, `null` when the analysis carries no evaluation. */
function policyCompliant(analysis: AnalysisRecord): boolean | null {
  const status = analysis.securityPolicies?.status;
  if (!status) return null;
  return status !== 'violated';
}

function summarizeService(
  service: ServiceRecord,
  latest: Latest,
  riskWeights: Parameters<typeof codeReportService.calculateRiskScore>[1],
) {
  return {
    id: service.id,
    name: service.name,
    slug: service.slug,
    lastAnalysisAt: latest ? dateOf(latest.analysis.createdAt) : null,
    score: latest
      ? codeReportService.calculateRiskScore(latest.summary.vulnerabilities, riskWeights)
      : null,
    severityCounts: latest ? { ...latest.summary.vulnerabilities } : null,
    policyCompliant: latest ? policyCompliant(latest.analysis) : null,
  };
}

// ---------------------------------------------------------------------------------------------
// GET /api/code-report/services?projectId=

export async function listServicesApi(locals: ApiLocals, url: URL): Promise<Response> {
  const projectId = url.searchParams.get('projectId')?.trim();
  if (!projectId) return badRequest('projectId is required');
  const page = parsePagination(url);
  if (!page.ok) return page.response;

  const access = await authorizeProject(locals, projectId, 'project:codereport:reports:read');
  if (!access.ok) return access.response;

  const services = (await codeReportService.listByProject(projectId)).sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  const { items: pageServices, nextCursor } = paginate(services, page);
  const riskWeights = await codeReportService.getRiskWeightsByProjectId(projectId);
  const items = await Promise.all(
    pageServices.map(async (service) =>
      summarizeService(service, await latestCompleted(service.id), riskWeights),
    ),
  );
  return list(items, nextCursor);
}

// ---------------------------------------------------------------------------------------------
// GET /api/code-report/services/[id]

async function linkedMonitors(locals: ApiLocals, project: ProjectRecord, serviceId: string) {
  if (!project.modules?.monitoring) return null;
  if (!(await callerCan(locals, 'project:monitoring:monitors:read', projectContext(project)))) {
    return null;
  }
  try {
    const records = (await monitorService.listRecordsByProject(project.id)).filter(
      (record) => record.serviceId === serviceId,
    );
    const [monitors, stats] = await Promise.all([
      monitorService.listByService(project.id, serviceId),
      monitoringRuntime.stats(records).catch(() => []),
    ]);
    const statusById = new Map(stats.map((entry) => [entry.monitorId, entry.status]));
    return monitors.map((monitor) => ({
      id: monitor.id,
      name: monitor.name,
      status: statusById.get(monitor.id) ?? (monitor.enabled ? 'pending' : 'paused'),
    }));
  } catch {
    return null;
  }
}

export async function getServiceApi(locals: ApiLocals, serviceId: string): Promise<Response> {
  const access = await authorizeService(locals, serviceId, 'project:codereport:reports:read');
  if (!access.ok) return access.response;
  const { project, service } = access;

  const [latest, riskWeights, monitors] = await Promise.all([
    latestCompleted(service.id),
    codeReportService.getRiskWeightsByProjectId(project.id),
    linkedMonitors(locals, project, service.id),
  ]);

  const failedRules = (latest?.analysis.securityPolicies?.failed ?? [])
    .flatMap((evaluation) =>
      evaluation.violations.map((violation) => ({
        policy: evaluation.policyName,
        enforcement: evaluation.enforcement,
        rule: violation.label,
        actual: violation.actual,
        limit: violation.limit,
        message: trim(violation.message),
      })),
    )
    .slice(0, MAX_FAILED_RULES);

  const git = latest?.analysis.gitInfo;
  return ok({
    ...summarizeService(service, latest, riskWeights),
    projectId: project.id,
    commit: git?.commit ?? null,
    branch: git?.branch ?? null,
    securityPolicy: latest
      ? {
          status: latest.analysis.securityPolicies?.status ?? null,
          compliant: policyCompliant(latest.analysis),
          failedRules,
        }
      : null,
    ...(monitors ? { monitors } : {}),
  });
}

// ---------------------------------------------------------------------------------------------
// GET /api/code-report/services/[id]/vulnerabilities

/** CVE ids (and aliases) of the KEV catalog the feed knows for the organization; empty if unknown. */
async function kevIds(organizationId: string | undefined): Promise<Set<string>> {
  const ids = new Set<string>();
  if (!organizationId) return ids;
  try {
    const { items } = await cveFeedQueryService.getView(organizationId);
    for (const { advisory } of items) {
      if (!advisory.kev) continue;
      for (const id of [advisory.id, ...advisory.aliases]) ids.add(id.toUpperCase());
    }
  } catch {
    // the feed is optional: without it nothing is flagged as KEV
  }
  return ids;
}

export async function listVulnerabilitiesApi(
  locals: ApiLocals,
  serviceId: string,
  url: URL,
): Promise<Response> {
  const page = parsePagination(url);
  if (!page.ok) return page.response;

  const rawSeverity = url.searchParams.get('severity');
  let severities: Set<Severity> | null = null;
  if (rawSeverity !== null) {
    const requested = rawSeverity
      .split(',')
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
    if (
      requested.length === 0 ||
      requested.some((value) => !SEVERITIES.includes(value as Severity))
    ) {
      return badRequest(`severity must be a comma separated list of: ${SEVERITIES.join(', ')}`);
    }
    severities = new Set(requested as Severity[]);
  }

  const rawFixable = url.searchParams.get('fixable');
  if (rawFixable !== null && rawFixable !== 'true' && rawFixable !== 'false') {
    return badRequest('fixable must be true or false');
  }

  const access = await authorizeService(
    locals,
    serviceId,
    'project:codereport:vulnerabilities:read',
  );
  if (!access.ok) return access.response;

  const latest = await latestCompleted(access.service.id);
  // the only reader of the raw result here: the findings themselves
  if (latest) await codeReportAnalysisService.attachResults([latest.analysis]);
  const findings = latest ? extractVulnerabilities(latest.analysis.result) : [];
  const kev = await kevIds(access.project.organization?.id);

  const items = findings
    .filter((finding) => !severities || severities.has(finding.severity))
    .filter(
      (finding) => rawFixable === null || Boolean(finding.fixedVersion) === (rawFixable === 'true'),
    )
    .map((finding) => ({
      id: finding.id,
      package: finding.packageName,
      installedVersion: finding.installedVersion,
      fixedVersion: finding.fixedVersion || null,
      severity: finding.severity,
      kev: kev.has(finding.id.toUpperCase()),
      title: trim(finding.title),
    }))
    .sort(
      (a, b) =>
        SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
        Number(b.kev) - Number(a.kev) ||
        a.id.localeCompare(b.id) ||
        a.package.localeCompare(b.package),
    );

  const { items: pageItems, nextCursor } = paginate(items, page);
  return list(pageItems, nextCursor);
}
