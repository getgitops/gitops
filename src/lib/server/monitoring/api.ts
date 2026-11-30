import {
  MonitorValidationError,
  monitorService,
  monitoringRuntime,
  type MonitorHeaderInput,
  type MonitorInput,
  type MonitorRecord,
  type MonitorStats,
  type MonitorView,
} from '#modules/monitoring';
import { projectService } from '#modules/projects';
import {
  apiError,
  badRequest,
  callerCan,
  forbidden,
  isMcpCaller,
  list,
  notFound,
  ok,
  paginate,
  parsePagination,
  type ApiLocals,
} from '#lib/server/api';
import { loadMonitorsWithStats } from '#lib/server/monitoring/page';
import type { PermissionGrant } from '#lib/permissions';

type Action = 'read' | 'create' | 'test';

type ApiProject = {
  id: string;
  modules?: { monitoring?: boolean } | null;
  organization?: { id: string } | null;
};

type Guard = { ok: true; project: ApiProject } | { ok: false; response: Response };

/**
 * Permission-first: a project the caller cannot read is a 404; one it can read but not act on
 * is a 403; only then does the module flag matter (409).
 */
async function guardProject(
  locals: ApiLocals,
  projectId: string | null | undefined,
  action: Action,
): Promise<Guard> {
  const id = projectId?.trim();
  if (!id) return { ok: false, response: badRequest('projectId is required') };
  const project = (await projectService.getProject(id).catch(() => null)) as ApiProject | null;
  if (!project) return { ok: false, response: notFound('Project not found') };

  const context = {
    scope: 'project' as const,
    projectId: project.id,
    organizationId: project.organization?.id,
  };
  const can = (name: Action) =>
    callerCan(locals, `project:monitoring:monitors:${name}` as PermissionGrant, context);
  if (!(await can('read'))) return { ok: false, response: notFound('Project not found') };
  if (action !== 'read' && !(await can(action))) return { ok: false, response: forbidden() };
  if (!project.modules?.monitoring) {
    return {
      ok: false,
      response: apiError(409, 'module_disabled', 'Monitoring is not enabled in this project'),
    };
  }
  return { ok: true, project };
}

/** The monitor behind `[id]` and its project, once the caller may act on it. */
async function guardMonitor(locals: ApiLocals, monitorId: string, action: Action) {
  const record = await monitorService.findRecordById(monitorId).catch(() => null);
  if (!record) return { ok: false as const, response: notFound('Monitor not found') };
  const guard = await guardProject(locals, record.projectId, action);
  if (!guard.ok) {
    // a monitor of a project the caller cannot read looks like a missing one
    return guard.response.status === 404
      ? { ok: false as const, response: notFound('Monitor not found') }
      : guard;
  }
  return { ok: true as const, project: guard.project, record };
}

function summary(monitor: MonitorView, stats: MonitorStats | null) {
  return {
    id: monitor.id,
    name: monitor.name,
    method: monitor.method,
    url: monitor.displayUrl,
    serviceId: monitor.serviceId,
    enabled: monitor.enabled,
    status: stats?.status ?? (monitor.enabled ? 'pending' : 'paused'),
    uptime24h: stats?.uptime.h24 ?? null,
    hasHeaders: monitor.headerNames.length > 0,
    hasBody: monitor.hasBody,
  };
}

function incidentView(row: {
  id: string;
  status: string;
  cause: string | null;
  httpStatus: number | null;
  error: string | null;
  startedAt: string;
  endedAt: string | null;
  failedChecks: number;
}) {
  return {
    id: row.id,
    status: row.status,
    cause: row.cause,
    httpStatus: row.httpStatus,
    error: row.error,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    failedChecks: row.failedChecks,
  };
}

async function detail(monitor: MonitorView, record: MonitorRecord) {
  const [stats, incidents] = await Promise.all([
    monitoringRuntime
      .stats([record])
      .then((rows) => rows[0] ?? null)
      .catch(() => null),
    monitoringRuntime.incidents(monitor.id, 10).catch(() => []),
  ]);
  return {
    ...summary(monitor, stats),
    headerNames: monitor.headerNames,
    intervalSeconds: monitor.intervalSeconds,
    timeoutMs: monitor.timeoutMs,
    expectedStatus: monitor.expectedStatus,
    uptime: {
      h24: stats?.uptime.h24 ?? null,
      d7: stats?.uptime.d7 ?? null,
      d30: stats?.uptime.d30 ?? null,
    },
    openIncident: stats?.openIncident ? incidentView(stats.openIncident) : null,
    incidents: incidents.map(incidentView),
  };
}

/** GET /api/monitoring/monitors?projectId=&serviceId= */
export async function listMonitors(locals: ApiLocals, url: URL): Promise<Response> {
  const guard = await guardProject(locals, url.searchParams.get('projectId'), 'read');
  if (!guard.ok) return guard.response;
  const page = parsePagination(url);
  if (!page.ok) return page.response;

  const serviceId = url.searchParams.get('serviceId')?.trim();
  const { monitors } = await loadMonitorsWithStats(guard.project.id);
  const rows = monitors
    .filter(({ monitor }) => !serviceId || monitor.serviceId === serviceId)
    .map(({ monitor, stats }) => summary(monitor, stats));
  const { items, nextCursor } = paginate(rows, page);
  return list(items, nextCursor);
}

/** GET /api/monitoring/monitors/[id] */
export async function getMonitor(locals: ApiLocals, monitorId: string): Promise<Response> {
  const guard = await guardMonitor(locals, monitorId, 'read');
  if (!guard.ok) return guard.response;
  const monitor = await monitorService.get(guard.record.projectId, monitorId);
  return ok(await detail(monitor, guard.record));
}

/**
 * GET /api/monitoring/status?projectId=. States are the real ones of the runtime: `up`,
 * `degraded`, `down`, `paused` (disabled) and `pending` (enabled, nothing checked yet).
 */
export async function getStatus(locals: ApiLocals, url: URL): Promise<Response> {
  const guard = await guardProject(locals, url.searchParams.get('projectId'), 'read');
  if (!guard.ok) return guard.response;

  const { monitors } = await loadMonitorsWithStats(guard.project.id);
  const counts = { up: 0, degraded: 0, down: 0, paused: 0, pending: 0 };
  const openIncidents: {
    monitorId: string;
    name: string;
    status: string;
    since: string;
    cause: string | null;
  }[] = [];
  for (const { monitor, stats } of monitors) {
    const view = summary(monitor, stats);
    counts[view.status as keyof typeof counts]++;
    if (stats?.openIncident) {
      openIncidents.push({
        monitorId: monitor.id,
        name: monitor.name,
        status: stats.openIncident.status,
        since: stats.openIncident.startedAt,
        cause: stats.openIncident.cause,
      });
    }
  }
  return ok({ ...counts, total: monitors.length, openIncidents });
}

function parseHeaders(value: unknown): { ok: true; headers: MonitorHeaderInput[] } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, headers: [] };
  if (!Array.isArray(value)) return { ok: false };
  const headers: MonitorHeaderInput[] = [];
  for (const row of value) {
    const entry = row as { name?: unknown; value?: unknown } | null;
    if (!entry || typeof entry.name !== 'string' || typeof entry.value !== 'string') {
      return { ok: false };
    }
    headers.push({ name: entry.name, value: entry.value });
  }
  return { ok: true, headers };
}

/** POST /api/monitoring/monitors: JSON body with `projectId` and the `MonitorInput` fields. */
export async function createMonitor(locals: ApiLocals, request: Request): Promise<Response> {
  const raw: unknown = await request.json().catch(() => null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return badRequest('A JSON object body is required');
  }
  const body = raw as Record<string, unknown>;
  const guard = await guardProject(
    locals,
    typeof body.projectId === 'string' ? body.projectId : null,
    'create',
  );
  if (!guard.ok) return guard.response;

  // v1: an MCP key never carries a monitor's secrets (ADR 0005)
  const hasHeaders = Array.isArray(body.headers) ? body.headers.length > 0 : Boolean(body.headers);
  if (isMcpCaller(locals) && (hasHeaders || (body.body !== undefined && body.body !== null))) {
    return apiError(
      400,
      'mcp_monitor_secrets_not_allowed',
      'MCP keys cannot set monitor headers or body; create the monitor with a regular API key or the UI',
    );
  }

  const headers = parseHeaders(body.headers);
  const errors: Record<string, string> = {};
  if (!headers.ok) errors.headers = 'invalid_header';
  if (body.body !== undefined && body.body !== null && typeof body.body !== 'string') {
    errors.body = 'required';
  }
  if (Object.keys(errors).length > 0) {
    return apiError(400, 'validation_failed', 'Invalid monitor', prefixed(errors));
  }

  const { projectId: _projectId, ...fields } = body;
  const input: MonitorInput = {
    ...fields,
    headers: headers.ok ? headers.headers : [],
    body: typeof body.body === 'string' ? body.body : null,
  };
  try {
    const monitor = await monitorService.create(guard.project.id, input);
    const record = await monitorService.getRecord(guard.project.id, monitor.id);
    return ok(await detail(monitor, record), 201);
  } catch (err) {
    if (err instanceof MonitorValidationError) {
      return apiError(400, 'validation_failed', 'Invalid monitor', prefixed(err.errors));
    }
    throw err;
  }
}

const prefixed = (errors: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(errors).map(([key, code]) => [key, `monitoring.errors.${code}`]),
  );

/** POST /api/monitoring/monitors/[id]/test: one check of the stored monitor, nothing is saved. */
export async function testMonitor(locals: ApiLocals, monitorId: string): Promise<Response> {
  const guard = await guardMonitor(locals, monitorId, 'test');
  if (!guard.ok) return guard.response;
  const { outcome } = await monitorService.test(guard.record.projectId, {}, monitorId);
  return ok({
    status: outcome.status,
    httpStatus: outcome.httpStatus,
    latencyMs: outcome.latencyMs,
    error: outcome.error,
  });
}
