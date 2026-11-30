import { test, expect, getSeed } from '../fixtures/auth';

// read-only Code Report API (#125): a user (cookie) or a project key sees its project; everyone
// else gets 404 (existence not revealed) or 403 when the project is readable but not the action
const seed = getSeed();
const services = `/api/code-report/services?projectId=${seed.primaryProjectId}`;
const detail = `/api/code-report/services/${seed.seededServiceId}`;
const vulnerabilities = `${detail}/vulnerabilities`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

test.describe('code report API — session', () => {
  test('a project viewer reads projects, services, report and vulnerabilities', async ({
    page,
    loginAs,
  }) => {
    await loginAs('projectViewer');

    const projects = await page.request.get('/api/projects');
    expect(projects.status()).toBe(200);
    const { items } = await projects.json();
    const mine = items.find((p: { id: string }) => p.id === seed.primaryProjectId);
    expect(mine).toMatchObject({
      slug: seed.primaryProjectSlug,
      organization: { id: seed.primaryOrgId, slug: seed.primaryOrgSlug },
    });
    expect(mine.modules).toContain('codereport');
    expect(items.some((p: { slug: string }) => p.slug === seed.outsiderProjectSlug)).toBe(false);

    const list = await page.request.get(services);
    expect(list.status()).toBe(200);
    const listed = await list.json();
    expect(listed.items.map((s: { id: string }) => s.id)).toContain(seed.seededServiceId);

    const report = await page.request.get(detail);
    expect(report.status()).toBe(200);
    expect(await report.json()).toMatchObject({
      id: seed.seededServiceId,
      name: 'E2E Seeded Service',
      lastAnalysisAt: null,
    });

    const cves = await page.request.get(vulnerabilities);
    expect(cves.status()).toBe(200);
    expect(await cves.json()).toEqual({ items: [], nextCursor: null });
  });

  test('invalid parameters are 400 with a normalized error', async ({ page, loginAs }) => {
    await loginAs('projectViewer');
    const response = await page.request.get(`${vulnerabilities}?severity=nasty`);
    expect(response.status()).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'invalid_request' });
    expect((await page.request.get('/api/code-report/services')).status()).toBe(400);
  });

  test('a project:project:read-only user is forbidden, not 404', async ({ page, loginAs }) => {
    await loginAs('projectReadOnly');
    expect((await page.request.get(services)).status()).toBe(403);
    expect((await page.request.get(detail)).status()).toBe(403);
    expect((await page.request.get(vulnerabilities)).status()).toBe(403);
  });

  test('a user of another organization gets 404 everywhere', async ({ page, loginAs }) => {
    await loginAs('projectOutsider');
    expect((await page.request.get(services)).status()).toBe(404);
    expect((await page.request.get(detail)).status()).toBe(404);
    expect((await page.request.get(vulnerabilities)).status()).toBe(404);
    expect(
      (await page.request.get(`/api/projects?organizationId=${seed.primaryOrgId}`)).status(),
    ).toBe(404);
    const { items } = await (await page.request.get('/api/projects')).json();
    expect(items.some((p: { id: string }) => p.id === seed.primaryProjectId)).toBe(false);
  });

  test('without a session the API answers 401', async ({ request }) => {
    expect((await request.get(services)).status()).toBe(401);
  });
});

test.describe('code report API — project keys', () => {
  test('a key reads its own project', async ({ request }) => {
    const headers = bearer(seed.apiKeys.readOnly);
    expect((await request.get(services, { headers })).status()).toBe(200);
    expect((await request.get(detail, { headers })).status()).toBe(200);
    const { items } = await (await request.get('/api/projects', { headers })).json();
    expect(items.map((p: { id: string }) => p.id)).toEqual([seed.primaryProjectId]);
  });

  test('a key of another project gets 404', async ({ request }) => {
    const headers = bearer(seed.apiKeys.outsiderProject);
    expect((await request.get(services, { headers })).status()).toBe(404);
    expect((await request.get(detail, { headers })).status()).toBe(404);
    expect((await request.get(vulnerabilities, { headers })).status()).toBe(404);
  });
});
