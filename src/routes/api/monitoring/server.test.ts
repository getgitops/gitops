import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckOutcome } from '#lib/monitoring/types';
import type { IncidentRow } from '#modules/monitoring/domain/aggregates';

const SECRET = 'Bearer s3cr3t-token-value';
const BODY_SECRET = 'body-secret-payload';

// grants per caller (`user:<id>` / `key:<id>`) and project id
const grants: Record<string, Record<string, string[]>> = {};
const projects: Record<string, { id: string; modules: { monitoring: boolean } }> = {};
const incidents: IncidentRow[] = [];
let checkResult: CheckOutcome = {
  status: 'up',
  cause: null,
  httpStatus: 200,
  latencyMs: 12,
  error: null,
  startedAt: '',
  endedAt: '',
};

vi.mock('#modules/auth', () => ({
  cancanService: {
    canSessionUser: async (
      user: { id?: string } | null,
      permission: string,
      context: { projectId?: string },
    ) => (grants[`user:${user?.id}`]?.[context.projectId ?? ''] ?? []).includes(permission),
    canApiKey: (key: { id: string }, permission: string, context: { projectId?: string }) =>
      (grants[`key:${key.id}`]?.[context.projectId ?? ''] ?? []).includes(permission),
  },
}));

vi.mock('#modules/organization', () => ({ organizationService: {} }));

vi.mock('#modules/projects', () => ({
  projectService: {
    getProject: async (id: string) =>
      projects[id] ? { ...projects[id], organization: { id: 'org-1' } } : null,
  },
}));

vi.mock('#modules/code-report', () => ({
  codeReportService: { listByProject: async () => [] },
}));

vi.mock('#modules/monitoring', async () => {
  const { MonitorService, MonitorValidationError, MonitorNotFoundError } =
    await import('#modules/monitoring/application/monitor.service');
  const { InMemoryMonitorStore } = await import('#modules/monitoring/application/testing');
  const { MONITOR_DEFAULTS, MONITOR_LIMITS, MONITOR_INTERVAL_OPTIONS } =
    await import('#modules/monitoring/domain/monitor-limits.data');
  const vault = new Map<string, unknown>();
  const store = new InMemoryMonitorStore();
  const monitorService = new MonitorService({
    store,
    services: { getProjectIdOf: async () => null },
    encrypt: (id, secrets) => {
      vault.set(id, secrets);
      return `enc:${id}`;
    },
    decrypt: (id, stored) => (stored ? (vault.get(id) as never) : { headers: {}, body: null }),
    runCheck: async () => ({ outcome: checkResult, preview: null }),
    allowPrivateTargets: () => false,
  });
  const monitoringRuntime = {
    stats: async (records: { id: string }[]) =>
      records.map((record) => ({
        monitorId: record.id,
        status: record.id === 'down-monitor' ? 'down' : 'up',
        since: null,
        incidentId: null,
        lastCheck: null,
        uptime: { h24: 1, d7: 0.99, d30: 0.98, d90: 0.97 },
        openIncident: incidents.find((row) => row.monitorId === record.id && !row.endedAt) ?? null,
      })),
    incidents: async (monitorId: string, limit: number) =>
      incidents.filter((row) => row.monitorId === monitorId).slice(0, limit),
  };
  return {
    monitorService,
    monitoringRuntime,
    monitoringInfo: () => ({}),
    MonitorValidationError,
    MonitorNotFoundError,
    MONITOR_DEFAULTS,
    MONITOR_LIMITS,
    MONITOR_INTERVAL_OPTIONS,
    store,
  };
});

const { store } = (await import('#modules/monitoring')) as unknown as {
  store: import('#modules/monitoring/application/testing').InMemoryMonitorStore;
};
const listRoute = await import('./monitors/+server');
const itemRoute = await import('./monitors/[id]/+server');
const testRoute = await import('./monitors/[id]/test/+server');
const statusRoute = await import('./status/+server');

const READ = 'project:monitoring:monitors:read';
const CREATE = 'project:monitoring:monitors:create';
const TEST = 'project:monitoring:monitors:test';

const user = (id: string) => ({ user: { id } });
const key = (id: string, audience?: 'mcp') => ({ apiKey: { id, audience } });
const urlOf = (query = '') => new URL(`http://localhost/api/monitoring/monitors?${query}`);
const post = (locals: object, body: unknown) =>
  listRoute.POST({
    locals,
    request: new Request('http://localhost/api/monitoring/monitors', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  } as never);
const valid = { projectId: 'p1', name: 'API', url: 'https://api.example.com/health?token=abc' };

async function seedMonitor(overrides: Record<string, unknown> = {}) {
  const response = await post(key('rw'), {
    ...valid,
    headers: [{ name: 'Authorization', value: SECRET }],
    method: 'POST',
    body: BODY_SECRET,
    ...overrides,
  });
  return (await response.json()) as { id: string };
}

describe('/api/monitoring', () => {
  beforeEach(() => {
    store.rows = [];
    incidents.length = 0;
    for (const k of Object.keys(grants)) delete grants[k];
    for (const k of Object.keys(projects)) delete projects[k];
    projects.p1 = { id: 'p1', modules: { monitoring: true } };
    projects.off = { id: 'off', modules: { monitoring: false } };
    grants['key:rw'] = { p1: [READ, CREATE, TEST], off: [READ, CREATE] };
    grants['key:ro'] = { p1: [READ] };
    grants['key:mcp'] = { p1: [READ, CREATE, TEST] };
    grants['user:u1'] = { p1: [READ, CREATE, TEST] };
    grants['user:nobody'] = {};
  });

  it('creates a monitor and returns the detail shape without secrets', async () => {
    const response = await post(key('rw'), {
      ...valid,
      headers: [{ name: 'Authorization', value: SECRET }],
      method: 'POST',
      body: BODY_SECRET,
    });
    expect(response.status).toBe(201);
    const json = await response.json();
    expect(json).toMatchObject({
      name: 'API',
      method: 'POST',
      url: 'https://api.example.com/health',
      status: 'up',
      hasHeaders: true,
      hasBody: true,
      headerNames: ['Authorization'],
      uptime: { h24: 1, d7: 0.99, d30: 0.98 },
      openIncident: null,
      incidents: [],
    });
  });

  it('never leaks header values or the body in any response', async () => {
    const created = await post(key('rw'), {
      ...valid,
      headers: [{ name: 'Authorization', value: SECRET }],
      method: 'POST',
      body: BODY_SECRET,
    });
    const { id } = (await created.clone().json()) as { id: string };
    const responses = [
      created,
      await listRoute.GET({ locals: key('ro'), url: urlOf('projectId=p1') } as never),
      await itemRoute.GET({ locals: key('ro'), params: { id } } as never),
      await testRoute.POST({ locals: key('rw'), params: { id } } as never),
      await statusRoute.GET({
        locals: key('ro'),
        url: new URL('http://localhost/api/monitoring/status?projectId=p1'),
      } as never),
    ];
    for (const response of responses) {
      const text = JSON.stringify(await response.json());
      expect(text).not.toContain('s3cr3t');
      expect(text).not.toContain(BODY_SECRET);
      expect(text).not.toContain('token=abc');
    }
  });

  it('lists with pagination, filters and permissions (404 unreadable, no pagination leak)', async () => {
    await seedMonitor();
    await seedMonitor({ name: 'Other' });
    const page = await listRoute.GET({
      locals: key('ro'),
      url: urlOf('projectId=p1&limit=1'),
    } as never);
    const json = await page.json();
    expect(json.items).toHaveLength(1);
    expect(json.nextCursor).toBeTruthy();
    expect(json.items[0]).toEqual({
      id: expect.any(String),
      name: 'API',
      method: 'POST',
      url: 'https://api.example.com/health',
      serviceId: null,
      enabled: true,
      status: 'up',
      uptime24h: 1,
      hasHeaders: true,
      hasBody: true,
    });
    const filtered = await listRoute.GET({
      locals: key('ro'),
      url: urlOf('projectId=p1&serviceId=nope'),
    } as never);
    expect((await filtered.json()).items).toEqual([]);

    for (const query of ['projectId=missing', 'projectId=p1']) {
      const response = await listRoute.GET({ locals: user('nobody'), url: urlOf(query) } as never);
      expect(response.status).toBe(404);
    }
    expect((await listRoute.GET({ locals: key('ro'), url: urlOf('') } as never)).status).toBe(400);
  });

  it('detail includes uptime, open incident and the last incidents; unknown or unreadable is 404', async () => {
    const { id } = await seedMonitor();
    incidents.push({
      id: 'i1',
      monitorId: id,
      projectId: 'p1',
      status: 'down',
      cause: 'timeout',
      httpStatus: null,
      error: 'timeout',
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: null,
      failedChecks: 3,
    });
    const response = await itemRoute.GET({ locals: key('ro'), params: { id } } as never);
    const json = await response.json();
    expect(json.openIncident).toMatchObject({ id: 'i1', status: 'down', cause: 'timeout' });
    expect(json.incidents).toHaveLength(1);

    expect(
      (await itemRoute.GET({ locals: key('ro'), params: { id: 'nope' } } as never)).status,
    ).toBe(404);
    expect((await itemRoute.GET({ locals: user('nobody'), params: { id } } as never)).status).toBe(
      404,
    );
  });

  it('status counts the real states and lists open incidents', async () => {
    const { id } = await seedMonitor();
    store.rows.push({ ...store.rows[0], id: 'down-monitor', name: 'Down one' });
    store.rows.push({ ...store.rows[0], id: 'off-monitor', name: 'Off', enabled: false });
    incidents.push({
      id: 'i2',
      monitorId: 'down-monitor',
      projectId: 'p1',
      status: 'down',
      cause: 'unexpected_status',
      httpStatus: 503,
      error: 'x',
      startedAt: '2026-01-02T00:00:00.000Z',
      endedAt: null,
      failedChecks: 2,
    });
    const response = await statusRoute.GET({
      locals: key('ro'),
      url: new URL('http://localhost/api/monitoring/status?projectId=p1'),
    } as never);
    const json = await response.json();
    expect(id).toBeTruthy();
    expect(json).toMatchObject({ up: 2, degraded: 0, down: 1, pending: 0, total: 3 });
    expect(json.openIncidents).toEqual([
      {
        monitorId: 'down-monitor',
        name: 'Down one',
        status: 'down',
        since: '2026-01-02T00:00:00.000Z',
        cause: 'unexpected_status',
      },
    ]);
  });

  it('create: 403 without create, 404 without read, 409 module off, 400 validation', async () => {
    expect((await post(key('ro'), valid)).status).toBe(403);
    expect((await post(user('nobody'), valid)).status).toBe(404);
    expect((await post(key('rw'), { ...valid, projectId: 'missing' })).status).toBe(404);

    const off = await post(key('rw'), { ...valid, projectId: 'off' });
    expect(off.status).toBe(409);
    expect((await off.json()).code).toBe('module_disabled');

    const invalid = await post(key('rw'), { projectId: 'p1', name: '', url: 'ftp://x' });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      code: 'validation_failed',
      errors: { name: 'monitoring.errors.required', url: 'monitoring.errors.invalid_url' },
    });

    const priv = await post(key('rw'), { ...valid, url: 'http://127.0.0.1:8080' });
    expect((await priv.json()).errors.url).toBe('monitoring.errors.private_target');

    const badHeaders = await post(key('rw'), { ...valid, headers: 'nope' });
    expect((await badHeaders.json()).errors.headers).toBe('monitoring.errors.invalid_header');
    expect(store.rows).toHaveLength(0);
  });

  it('an MCP key cannot send headers or body; it can create without them', async () => {
    const mcp = key('mcp', 'mcp');
    for (const extra of [{ headers: [{ name: 'X-Token', value: 'v' }] }, { body: 'payload' }]) {
      const response = await post(mcp, { ...valid, method: 'POST', ...extra });
      expect(response.status).toBe(400);
      expect((await response.json()).code).toBe('mcp_monitor_secrets_not_allowed');
    }
    expect(store.rows).toHaveLength(0);
    expect((await post(mcp, { ...valid, headers: [] })).status).toBe(201);
    // sessions and regular keys keep today's behaviour
    expect(
      (await post(user('u1'), { ...valid, headers: [{ name: 'X-Token', value: 'v' }] })).status,
    ).toBe(201);
  });

  it('test runs one check and returns only the outcome', async () => {
    const { id } = await seedMonitor();
    checkResult = { ...checkResult, status: 'down', httpStatus: 503, error: 'got 503' };
    const response = await testRoute.POST({ locals: key('rw'), params: { id } } as never);
    expect(await response.json()).toEqual({
      status: 'down',
      httpStatus: 503,
      latencyMs: 12,
      error: 'got 503',
    });
    expect((await testRoute.POST({ locals: key('ro'), params: { id } } as never)).status).toBe(403);
    expect((await testRoute.POST({ locals: user('nobody'), params: { id } } as never)).status).toBe(
      404,
    );
    expect(
      (await testRoute.POST({ locals: key('rw'), params: { id: 'nope' } } as never)).status,
    ).toBe(404);
  });
});
