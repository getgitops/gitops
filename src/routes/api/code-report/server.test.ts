import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildStoredSummary } from '#lib/code-report/analysis-summary';

// grants per caller (`user:<id>` / `key:<id>`) and context key (`org:<id>` / `project:<id>`)
const grants: Record<string, Record<string, string[]>> = {};
const keyProjects: Record<string, string | null> = {};

const contextKey = (context: { scope: string; organizationId?: string; projectId?: string }) =>
  context.scope === 'project' ? `project:${context.projectId}` : `org:${context.organizationId}`;

vi.mock('#modules/auth', () => ({
  cancanService: {
    canSessionUser: async (user: { id?: string } | null, permission: string, context: never) =>
      (grants[`user:${user?.id}`]?.[contextKey(context)] ?? []).includes(permission),
    canApiKey: (
      key: { id: string },
      permission: string,
      context: { scope: string; projectId?: string },
    ) => {
      const own = keyProjects[key.id];
      if (own && (context.scope !== 'project' || context.projectId !== own)) return false;
      return (grants[`key:${key.id}`]?.[contextKey(context as never)] ?? []).includes(permission);
    },
  },
}));

const orgs: Record<string, { id: string; slug: string; name: string }> = {
  'org-1': { id: 'org-1', slug: 'acme', name: 'Acme' },
  'org-2': { id: 'org-2', slug: 'other', name: 'Other' },
};
const projects = [
  {
    id: 'p1',
    slug: 'billing',
    name: 'Billing',
    organization: orgs['org-1'],
    modules: { codereport: true, monitoring: true, vault: false, stateiac: false },
  },
  {
    id: 'p2',
    slug: 'web',
    name: 'Web',
    organization: orgs['org-1'],
    modules: { codereport: true, monitoring: false, vault: false, stateiac: false },
  },
  {
    id: 'p3',
    slug: 'secret',
    name: 'Secret',
    organization: orgs['org-2'],
    modules: { codereport: true, monitoring: false, vault: false, stateiac: false },
  },
];

vi.mock('#modules/organization', () => ({
  organizationService: {
    getOrganization: async (id: string) => {
      if (!orgs[id]) throw new Error('Organization not found');
      return orgs[id];
    },
  },
}));

vi.mock('#modules/projects', () => ({
  projectService: {
    listProjects: async () => projects,
    listProjectsByOrganization: async (id: string) =>
      projects.filter((project) => project.organization.id === id),
    getProject: async (id: string) => {
      const project = projects.find((candidate) => candidate.id === id);
      if (!project) throw new Error('Project not found');
      return project;
    },
  },
}));

const trivy = (vulnerabilities: Record<string, unknown>[]) => ({
  Results: [{ Target: 'package-lock.json', Vulnerabilities: vulnerabilities }],
  Metadata: { huge: 'x'.repeat(5000) },
});
const vuln = (
  id: string,
  severity: string,
  fixed: string,
  extra: Record<string, unknown> = {},
) => ({
  VulnerabilityID: id,
  PkgName: `pkg-${id}`,
  InstalledVersion: '1.0.0',
  FixedVersion: fixed,
  Severity: severity,
  Title: `Title of ${id}`,
  Description: 'long advisory text '.repeat(100),
  ...extra,
});

const services = [
  { id: 's1', projectId: 'p1', slug: 'api', name: 'API' },
  { id: 's2', projectId: 'p1', slug: 'worker', name: 'Worker' },
  { id: 's3', projectId: 'p2', slug: 'site', name: 'Site' },
];
const analyses: Record<string, Record<string, unknown>> = {};

vi.mock('#modules/code-report', () => ({
  codeReportService: {
    listByProject: async (projectId: string) =>
      services.filter((service) => service.projectId === projectId),
    getById: async (id: string) => {
      const service = services.find((candidate) => candidate.id === id);
      if (!service) throw new Error('Service not found');
      return service;
    },
    getRiskWeightsByProjectId: async () => ({ critical: 10, high: 5, medium: 2, low: 1 }),
    calculateRiskScore: (
      v: { critical: number; high: number; medium: number; low: number },
      w: { critical: number; high: number; medium: number; low: number },
    ) => v.critical * w.critical + v.high * w.high + v.medium * w.medium + v.low * w.low,
  },
  codeReportAnalysisService: {
    // the real service hands lists a stored `summary` and no raw result
    getLatestByTool: async (serviceId: string) => ({
      trivy: analyses[serviceId]
        ? { ...analyses[serviceId], summary: buildStoredSummary(analyses[serviceId].result) }
        : null,
    }),
    // attaches the raw result of the result store: the fixtures already carry it
    attachResults: async () => {},
  },
}));

let kev: string[] = [];
vi.mock('#modules/cve-feed', () => ({
  cveFeedQueryService: {
    getView: async () => ({
      items: kev.map((id) => ({ advisory: { id, aliases: [], kev: true } })),
    }),
  },
}));

vi.mock('#modules/monitoring', () => ({
  monitorService: {
    listRecordsByProject: async () => [
      { id: 'm1', serviceId: 's1' },
      { id: 'm2', serviceId: 's2' },
    ],
    listByService: async (_project: string, serviceId: string) =>
      serviceId === 's1'
        ? [{ id: 'm1', name: 'API health', enabled: true, url: 'https://x?token=secret' }]
        : [],
  },
  monitoringRuntime: { stats: async () => [{ monitorId: 'm1', status: 'up' }] },
}));

const root = await import('./services/+server');
const detail = await import('./services/[id]/+server');
const vulns = await import('./services/[id]/vulnerabilities/+server');
const projectsRoute = await import('../projects/+server');

const user = (id: string) => ({ user: { id } });

function call(
  handler: (event: never) => Response | Promise<Response>,
  query: string,
  locals: Record<string, unknown>,
  params: Record<string, string> = {},
) {
  return Promise.resolve(
    handler({ locals, params, url: new URL(`http://localhost/api/x?${query}`) } as never),
  );
}

const READ = ['project:project:read', 'project:codereport:reports:read'];

beforeEach(() => {
  for (const key of Object.keys(grants)) delete grants[key];
  kev = [];
  grants['user:viewer'] = {
    'project:p1': [
      ...READ,
      'project:codereport:vulnerabilities:read',
      'project:monitoring:monitors:read',
    ],
    'project:p2': READ,
  };
  grants['user:noVulns'] = { 'project:p1': READ };
  grants['user:nothing'] = {};
  grants['user:orgReader'] = { 'org:org-2': ['organization:projects:read'] };
  grants['user:reportsOnly'] = { 'project:p1': ['project:codereport:reports:read'] };
  grants['key:k1'] = {
    'project:p1': [...READ, 'project:codereport:vulnerabilities:read'],
  };
  keyProjects.k1 = 'p1';

  analyses.s1 = {
    id: 'a1',
    tool: 'trivy',
    status: 'completed',
    createdAt: '2026-03-01T10:00:00.000Z',
    gitInfo: { commit: 'abc123', branch: 'main' },
    result: trivy([
      vuln('CVE-1', 'LOW', ''),
      vuln('CVE-2', 'CRITICAL', '2.0.0'),
      vuln('CVE-3', 'HIGH', '1.5.0', { Title: 'T'.repeat(500) }),
      vuln('CVE-4', 'HIGH', ''),
      vuln('CVE-5', 'MEDIUM', '1.1.0'),
    ]),
    securityPolicies: {
      status: 'violated',
      failed: [
        {
          policyName: 'No criticals',
          enforcement: 'blocking',
          violations: [
            {
              label: 'Critical vulnerabilities',
              actual: 1,
              limit: 0,
              message: 'M'.repeat(400),
              samples: ['x'],
            },
          ],
        },
      ],
    },
  };
  analyses.s2 = { id: 'a2', tool: 'trivy', status: 'failed', createdAt: '2026-03-02T10:00:00Z' };
  delete analyses.s3;
});

describe('GET /api/projects', () => {
  it('lists only readable projects with organization and enabled modules', async () => {
    const response = await call(projectsRoute.GET, '', user('viewer'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.nextCursor).toBeNull();
    expect(body.items).toEqual([
      {
        id: 'p1',
        slug: 'billing',
        name: 'Billing',
        organization: { id: 'org-1', slug: 'acme', name: 'Acme' },
        modules: ['codereport', 'monitoring'],
      },
      {
        id: 'p2',
        slug: 'web',
        name: 'Web',
        organization: { id: 'org-1', slug: 'acme', name: 'Acme' },
        modules: ['codereport'],
      },
    ]);
  });

  it('filters by organization; missing or invisible organizations are 404', async () => {
    const own = await (
      await call(projectsRoute.GET, 'organizationId=org-1', user('viewer'))
    ).json();
    expect(own.items).toHaveLength(2);
    expect((await call(projectsRoute.GET, 'organizationId=nope', user('viewer'))).status).toBe(404);
    expect((await call(projectsRoute.GET, 'organizationId=org-2', user('viewer'))).status).toBe(
      404,
    );
    // someone who can list the organization's projects sees it, even without readable projects
    const empty = await call(projectsRoute.GET, 'organizationId=org-2', user('orgReader'));
    expect(empty.status).toBe(200);
    expect((await empty.json()).items).toEqual([]);
  });

  it('paginates with limit and cursor', async () => {
    const first = await (await call(projectsRoute.GET, 'limit=1', user('viewer'))).json();
    expect(first.items.map((p: { id: string }) => p.id)).toEqual(['p1']);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await (
      await call(projectsRoute.GET, `limit=1&cursor=${first.nextCursor}`, user('viewer'))
    ).json();
    expect(second.items.map((p: { id: string }) => p.id)).toEqual(['p2']);
    expect(second.nextCursor).toBeNull();
    expect((await call(projectsRoute.GET, 'limit=0', user('viewer'))).status).toBe(400);
    const bad = await call(projectsRoute.GET, 'cursor=%%%', user('viewer'));
    expect(bad.status).toBe(400);
    expect((await bad.json()).code).toBe('invalid_cursor');
  });

  it('a project API key only sees its own project', async () => {
    const body = await (
      await call(projectsRoute.GET, '', { apiKey: { id: 'k1', projectId: 'p1' } })
    ).json();
    expect(body.items.map((p: { id: string }) => p.id)).toEqual(['p1']);
  });
});

describe('GET /api/code-report/services', () => {
  it('requires projectId', async () => {
    const response = await call(root.GET, '', user('viewer'));
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('invalid_request');
  });

  it('summarizes the last analysis of each service', async () => {
    const response = await call(root.GET, 'projectId=p1', user('viewer'));
    expect(response.status).toBe(200);
    const { items, nextCursor } = await response.json();
    expect(nextCursor).toBeNull();
    expect(items).toEqual([
      {
        id: 's1',
        name: 'API',
        slug: 'api',
        lastAnalysisAt: '2026-03-01T10:00:00.000Z',
        score: 10 + 5 * 2 + 2 + 1,
        severityCounts: { critical: 1, high: 2, medium: 1, low: 1, unknown: 0 },
        policyCompliant: false,
      },
      // the latest analysis failed: no usable summary
      {
        id: 's2',
        name: 'Worker',
        slug: 'worker',
        lastAnalysisAt: null,
        score: null,
        severityCounts: null,
        policyCompliant: null,
      },
    ]);
  });

  it('paginates', async () => {
    const page = await (await call(root.GET, 'projectId=p1&limit=1', user('viewer'))).json();
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).not.toBeNull();
  });

  it('answers 404 for unknown or unreadable projects and 403 for a missing action', async () => {
    expect((await call(root.GET, 'projectId=nope', user('viewer'))).status).toBe(404);
    expect((await call(root.GET, 'projectId=p3', user('viewer'))).status).toBe(404);
    expect((await call(root.GET, 'projectId=p1', user('nothing'))).status).toBe(404);
    // can read the project but not the reports
    grants['user:projectOnly'] = { 'project:p1': ['project:project:read'] };
    expect((await call(root.GET, 'projectId=p1', user('projectOnly'))).status).toBe(403);
  });

  it('a project key stays in its project', async () => {
    const key = { apiKey: { id: 'k1', projectId: 'p1' } };
    expect((await call(root.GET, 'projectId=p1', key)).status).toBe(200);
    expect((await call(root.GET, 'projectId=p2', key)).status).toBe(404);
  });
});

describe('GET /api/code-report/services/[id]', () => {
  it('returns the report with the policy result and the linked monitors', async () => {
    const response = await call(detail.GET, '', user('viewer'), { id: 's1' });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      id: 's1',
      projectId: 'p1',
      commit: 'abc123',
      branch: 'main',
      lastAnalysisAt: '2026-03-01T10:00:00.000Z',
      score: 23,
      policyCompliant: false,
      securityPolicy: { status: 'violated', compliant: false },
      monitors: [{ id: 'm1', name: 'API health', status: 'up' }],
    });
    expect(body.securityPolicy.failedRules).toHaveLength(1);
    expect(body.securityPolicy.failedRules[0]).toMatchObject({
      policy: 'No criticals',
      rule: 'Critical vulnerabilities',
      actual: 1,
      limit: 0,
    });
    expect(body.securityPolicy.failedRules[0].message.length).toBeLessThanOrEqual(300);
    expect(JSON.stringify(body)).not.toMatch(/token=secret|Metadata|samples/);
  });

  it('omits monitors without monitors:read', async () => {
    const body = await (await call(detail.GET, '', user('noVulns'), { id: 's1' })).json();
    expect(body).not.toHaveProperty('monitors');
  });

  it('service without analysis has null fields', async () => {
    const body = await (await call(detail.GET, '', user('viewer'), { id: 's3' })).json();
    expect(body).toMatchObject({ lastAnalysisAt: null, score: null, securityPolicy: null });
  });

  it('404 for unknown services and unreadable projects, 403 without the action', async () => {
    expect((await call(detail.GET, '', user('viewer'), { id: 'nope' })).status).toBe(404);
    expect((await call(detail.GET, '', user('nothing'), { id: 's1' })).status).toBe(404);
    expect((await call(detail.GET, '', user('viewer'), { id: 'p3-service' })).status).toBe(404);
    grants['user:projectOnly'] = { 'project:p1': ['project:project:read'] };
    expect((await call(detail.GET, '', user('projectOnly'), { id: 's1' })).status).toBe(403);
  });
});

describe('GET /api/code-report/services/[id]/vulnerabilities', () => {
  const ids = (body: { items: { id: string }[] }) => body.items.map((item) => item.id);

  it('sorts by severity, then KEV, and trims the payload', async () => {
    kev = ['CVE-4'];
    const response = await call(vulns.GET, '', user('viewer'), { id: 's1' });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(ids(body)).toEqual(['CVE-2', 'CVE-4', 'CVE-3', 'CVE-5', 'CVE-1']);
    expect(body.items[1]).toEqual({
      id: 'CVE-4',
      package: 'pkg-CVE-4',
      installedVersion: '1.0.0',
      fixedVersion: null,
      severity: 'high',
      kev: true,
      title: 'Title of CVE-4',
    });
    const long = body.items.find((item: { id: string }) => item.id === 'CVE-3');
    expect(long.title.length).toBeLessThanOrEqual(300);
    expect(JSON.stringify(body)).not.toMatch(/long advisory text|Metadata/);
  });

  it('filters by severity list and fixable', async () => {
    const severity = await (
      await call(vulns.GET, 'severity=critical,low', user('viewer'), { id: 's1' })
    ).json();
    expect(ids(severity)).toEqual(['CVE-2', 'CVE-1']);
    const fixable = await (
      await call(vulns.GET, 'fixable=true', user('viewer'), { id: 's1' })
    ).json();
    expect(ids(fixable)).toEqual(['CVE-2', 'CVE-3', 'CVE-5']);
    const notFixable = await (
      await call(vulns.GET, 'severity=high&fixable=false', user('viewer'), { id: 's1' })
    ).json();
    expect(ids(notFixable)).toEqual(['CVE-4']);
  });

  it('paginates', async () => {
    const first = await (await call(vulns.GET, 'limit=2', user('viewer'), { id: 's1' })).json();
    expect(ids(first)).toEqual(['CVE-2', 'CVE-3']);
    const next = await (
      await call(vulns.GET, `limit=2&cursor=${first.nextCursor}`, user('viewer'), { id: 's1' })
    ).json();
    expect(ids(next)).toEqual(['CVE-4', 'CVE-5']);
  });

  it('rejects invalid parameters', async () => {
    for (const query of ['severity=nasty', 'severity=', 'fixable=maybe', 'limit=abc']) {
      const response = await call(vulns.GET, query, user('viewer'), { id: 's1' });
      expect(response.status).toBe(400);
      expect((await response.json()).code).toBe('invalid_request');
    }
  });

  it('needs vulnerabilities:read: 403 when the project is readable, 404 when it is not', async () => {
    expect((await call(vulns.GET, '', user('noVulns'), { id: 's1' })).status).toBe(403);
    expect((await call(vulns.GET, '', user('reportsOnly'), { id: 's1' })).status).toBe(403);
    expect((await call(vulns.GET, '', user('nothing'), { id: 's1' })).status).toBe(404);
    expect((await call(vulns.GET, '', user('viewer'), { id: 'nope' })).status).toBe(404);
  });

  it('empty when there is no completed analysis; keys work too', async () => {
    const empty = await (await call(vulns.GET, '', user('viewer'), { id: 's2' })).json();
    expect(empty).toEqual({ items: [], nextCursor: null });
    const key = { apiKey: { id: 'k1', projectId: 'p1' } };
    expect((await call(vulns.GET, '', key, { id: 's1' })).status).toBe(200);
    expect((await call(vulns.GET, '', key, { id: 's3' })).status).toBe(404);
  });
});
