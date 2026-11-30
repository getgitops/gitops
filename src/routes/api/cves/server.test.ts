import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ enabled: true }));
const grants: { users: Record<string, string[]>; apiKeys: Record<string, string[]> } = {
  users: {},
  apiKeys: {},
};

vi.mock('#modules/auth', () => ({
  cancanService: {
    canSessionUser: async (user: { id?: string } | null, permission: string) =>
      !!user?.id && (grants.users[user.id] ?? []).includes(permission),
    canApiKey: async (apiKey: { id: string }, permission: string) =>
      (grants.apiKeys[apiKey.id] ?? []).includes(permission),
  },
}));

vi.mock('#modules/organization', () => ({
  organizationService: {
    getOrganization: async (id: string) => {
      if (id !== 'org-1') throw new Error('not found');
      return { id, slug: 'kettu' };
    },
  },
}));

vi.mock('#modules/projects', () => ({
  projectService: {
    listProjectsByOrganization: async () => [
      {
        id: 'p1',
        slug: 'billing',
        name: 'Billing',
        status: 'active',
        modules: { codereport: true },
      },
    ],
  },
}));

vi.mock('#modules/cve-feed', async () => {
  const { buildAdvisory } = await import('#modules/cve-feed/domain/advisory');
  const { normalizeOsv } = await import('#modules/cve-feed/domain/osv');
  const { LODASH, OSV_LODASH, osvVuln } = await import('#modules/cve-feed/domain/fixtures');
  const { CveFeedQueryService } =
    await import('#modules/cve-feed/application/cve-feed-query.service');
  const { InMemoryCveFeedStore, watchlist } = await import('#modules/cve-feed/application/testing');
  const store = new InMemoryCveFeedStore();
  const high = buildAdvisory(normalizeOsv(OSV_LODASH, [LODASH])!, {}, '2026-11-01T00:00:00.000Z');
  high.summary = 'x'.repeat(400);
  const low = buildAdvisory(
    normalizeOsv(
      osvVuln({
        id: 'GHSA-2',
        aliases: ['CVE-2026-9'],
        database_specific: { severity: 'LOW' },
        severity: [],
        modified: '2026-10-01T00:00:00Z',
      }),
      [LODASH],
    )!,
    { kev: true },
    '2026-11-01T00:00:00.000Z',
  );
  for (const advisory of [high, low]) store.advisories.set(advisory.id, advisory);
  const query = new CveFeedQueryService({
    store,
    watchlists: {
      findByOrganization: async (id) =>
        id === 'org-1' ? watchlist('org-1', ['lodash'], { minSeverity: 'low' }) : null,
    },
    epssThreshold: 0.5,
    enabled: true,
    status: async () => ({ sources: [], lastRunAt: null }),
    scans: {
      occurrences: async (projects: unknown[]) =>
        projects.length === 0
          ? new Map()
          : new Map([
              [
                high.id.toUpperCase(),
                [
                  {
                    projectId: 'p1',
                    projectSlug: 'billing',
                    projectName: 'Billing',
                    serviceId: 's1',
                    serviceSlug: 'api',
                    serviceName: 'API',
                  },
                ],
              ],
            ]),
      packages: async () => [],
    } as never,
  });
  return {
    cveFeedQueryService: query,
    isCveFeedEnabled: () => state.enabled,
    highId: high.id,
  };
});

const feed = await import('./feed/+server');
const watchlist = await import('./watchlist/+server');
const detail = await import('./[cve]/+server');
const { highId } = (await import('#modules/cve-feed')) as unknown as { highId: string };

const READ = 'organization:cves:feed:read';
const PROJECTS = 'organization:projects:read';

function call(
  handler: (event: never) => Promise<Response> | Response,
  query: string,
  locals: Record<string, unknown>,
  params: Record<string, string> = {},
) {
  return handler({
    locals,
    params,
    url: new URL(`http://localhost/api/cves?${query}`),
  } as never);
}

const reader = { user: { id: 'reader' } };
const full = { user: { id: 'full' } };

describe('/api/cves', () => {
  beforeEach(() => {
    state.enabled = true;
    grants.users = { reader: [READ], full: [READ, PROJECTS], nobody: [PROJECTS] };
    grants.apiKeys = { key: [READ, PROJECTS] };
  });

  it('answers 404 to unknown organizations and callers without the feed permission', async () => {
    for (const handler of [feed.GET, watchlist.GET]) {
      expect((await call(handler, 'organizationId=org-9', full)).status).toBe(404);
      expect((await call(handler, 'organizationId=org-1', { user: { id: 'nobody' } })).status).toBe(
        404,
      );
      expect((await call(handler, 'organizationId=org-1', {})).status).toBe(404);
    }
    const missing = await call(feed.GET, '', full);
    expect(missing.status).toBe(400);
    await expect(missing.json()).resolves.toMatchObject({ code: 'invalid_request' });
  });

  it('returns the watchlist', async () => {
    const response = await call(watchlist.GET, 'organizationId=org-1', reader);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      feedEnabled: true,
      minSeverity: 'low',
      technologies: [{ id: 'lodash', name: 'Lodash', kind: 'catalog' }],
    });
  });

  it('lists the feed without "affectsMe" when the caller cannot read projects', async () => {
    const response = await call(feed.GET, 'organizationId=org-1', reader);
    const body = await response.json();
    expect(body.feedEnabled).toBe(true);
    expect(body.items.map((i: { id: string }) => i.id)).toEqual([highId, 'CVE-2026-9']);
    expect(body.items[0]).not.toHaveProperty('affectsMe');
    expect(body.items[0].summary.length).toBeLessThanOrEqual(300);
    expect(body.items[0]).toMatchObject({ technologies: ['lodash'], kev: false });
  });

  it('forbids affectsMe without organization:projects:read', async () => {
    const response = await call(feed.GET, 'organizationId=org-1&affectsMe=true', reader);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: 'forbidden' });
  });

  it('computes affectsMe with projects:read, for sessions and API keys', async () => {
    for (const locals of [full, { apiKey: { id: 'key' } }]) {
      const all = await (await call(feed.GET, 'organizationId=org-1', locals)).json();
      expect(all.items.map((i: { affectsMe: boolean }) => i.affectsMe)).toEqual([true, false]);
      const mine = await (
        await call(feed.GET, 'organizationId=org-1&affectsMe=true', locals)
      ).json();
      expect(mine.items.map((i: { id: string }) => i.id)).toEqual([highId]);
    }
  });

  it('filters by severity, kev and technology; rejects invalid parameters', async () => {
    const kev = await (await call(feed.GET, 'organizationId=org-1&kev=true', full)).json();
    expect(kev.items.map((i: { id: string }) => i.id)).toEqual(['CVE-2026-9']);
    const high = await (await call(feed.GET, 'organizationId=org-1&severity=high', full)).json();
    expect(high.items.map((i: { id: string }) => i.id)).toEqual([highId]);
    const other = await (
      await call(feed.GET, 'organizationId=org-1&technology=redis', full)
    ).json();
    expect(other.items).toEqual([]);

    for (const query of ['severity=bad', 'kev=maybe', 'limit=0', 'cursor=@@']) {
      const response = await call(feed.GET, `organizationId=org-1&${query}`, full);
      expect(response.status).toBe(400);
    }
  });

  it('paginates with an opaque cursor', async () => {
    const first = await (await call(feed.GET, 'organizationId=org-1&limit=1', full)).json();
    expect(first.items).toHaveLength(1);
    expect(first.total).toBe(2);
    const second = await (
      await call(feed.GET, `organizationId=org-1&limit=1&cursor=${first.nextCursor}`, full)
    ).json();
    expect(second.items.map((i: { id: string }) => i.id)).toEqual(['CVE-2026-9']);
    expect(second.nextCursor).toBeNull();
  });

  it('returns the detail, with affected services only with projects:read', async () => {
    const withProjects = await call(detail.GET, 'organizationId=org-1', full, { cve: highId });
    expect(withProjects.status).toBe(200);
    const body = await withProjects.json();
    expect(body).toMatchObject({ id: highId, affectsMe: true, feedEnabled: true });
    expect(body.affectedServices).toEqual([expect.objectContaining({ serviceId: 's1' })]);
    expect(body.fixedVersions).toContain('4.17.21');

    const without = await (
      await call(detail.GET, 'organizationId=org-1', reader, { cve: highId })
    ).json();
    expect(without).not.toHaveProperty('affectedServices');
    expect(without).not.toHaveProperty('affectsMe');
  });

  it('answers 404 for a CVE that is not in the feed or without permission', async () => {
    expect(
      (await call(detail.GET, 'organizationId=org-1', full, { cve: 'CVE-2099-1' })).status,
    ).toBe(404);
    expect(
      (await call(detail.GET, 'organizationId=org-1', { user: { id: 'nobody' } }, { cve: highId }))
        .status,
    ).toBe(404);
  });

  it('answers empty with feedEnabled false when the feed is disabled', async () => {
    state.enabled = false;
    await expect((await call(feed.GET, 'organizationId=org-1', full)).json()).resolves.toEqual({
      feedEnabled: false,
      items: [],
      nextCursor: null,
      total: 0,
    });
    await expect(
      (await call(detail.GET, 'organizationId=org-1', full, { cve: highId })).json(),
    ).resolves.toEqual({ feedEnabled: false, cve: null });
    const wl = await (await call(watchlist.GET, 'organizationId=org-1', full)).json();
    expect(wl).toMatchObject({ feedEnabled: false, technologies: [{ id: 'lodash' }] });
  });
});
