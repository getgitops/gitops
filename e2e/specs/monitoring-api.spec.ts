import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect } from '@playwright/test';
import { getSeed } from '../fixtures/auth';

const seed = getSeed();
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

// a local target (the e2e server runs with MONITORING_ALLOW_PRIVATE_TARGETS=true)
let target: http.Server;
let targetUrl = '';

test.beforeAll(async () => {
  target = http.createServer((_req, res) => res.writeHead(200).end('ok'));
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
  targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;
});

test.afterAll(() => {
  target.closeAllConnections();
  target.close();
});

test.describe('monitoring API', () => {
  test('a key with create permission adds a monitor that shows up in the list', async ({
    request,
  }) => {
    const name = `API monitor ${Date.now()}`;
    const created = await request.post('/api/monitoring/monitors', {
      headers: bearer(seed.apiKeys.write),
      data: {
        projectId: seed.primaryProjectId,
        name,
        url: `${targetUrl}/health?token=abc`,
        headers: [{ name: 'Authorization', value: 'Bearer e2e-secret-value' }],
      },
    });
    expect(created.status()).toBe(201);
    const monitor = await created.json();
    expect(monitor).toMatchObject({ name, hasHeaders: true, headerNames: ['Authorization'] });
    expect(JSON.stringify(monitor)).not.toContain('e2e-secret-value');
    expect(monitor.url).toBe(`${targetUrl}/health`);

    const listed = await request.get(
      `/api/monitoring/monitors?projectId=${seed.primaryProjectId}`,
      { headers: bearer(seed.apiKeys.readOnly) },
    );
    expect(listed.status()).toBe(200);
    const items = (await listed.json()).items as { id: string; name: string }[];
    expect(items.some((item) => item.id === monitor.id && item.name === name)).toBe(true);

    const detail = await request.get(`/api/monitoring/monitors/${monitor.id}`, {
      headers: bearer(seed.apiKeys.readOnly),
    });
    expect(detail.status()).toBe(200);

    const status = await request.get(`/api/monitoring/status?projectId=${seed.primaryProjectId}`, {
      headers: bearer(seed.apiKeys.readOnly),
    });
    expect((await status.json()).total).toBeGreaterThan(0);
  });

  test('validation errors come back per field', async ({ request }) => {
    const response = await request.post('/api/monitoring/monitors', {
      headers: bearer(seed.apiKeys.write),
      data: { projectId: seed.primaryProjectId, name: '', url: 'nope' },
    });
    expect(response.status()).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'validation_failed',
      errors: { name: 'monitoring.errors.required', url: 'monitoring.errors.invalid_url' },
    });
  });

  test('a read-only key cannot create (403) and a key of another project sees nothing (404)', async ({
    request,
  }) => {
    const data = { projectId: seed.primaryProjectId, name: 'Nope', url: targetUrl };
    const readOnly = await request.post('/api/monitoring/monitors', {
      headers: bearer(seed.apiKeys.readOnly),
      data,
    });
    expect(readOnly.status()).toBe(403);

    const outsider = await request.get(
      `/api/monitoring/monitors?projectId=${seed.primaryProjectId}`,
      { headers: bearer(seed.apiKeys.outsiderProject) },
    );
    expect(outsider.status()).toBe(404);

    const anonymous = await request.get(
      `/api/monitoring/monitors?projectId=${seed.primaryProjectId}`,
    );
    expect(anonymous.status()).toBe(401);
  });
});
