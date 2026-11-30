import { test, expect } from '@playwright/test';
import { getSeed } from '../fixtures/auth';

const seed = getSeed();
const mcp = { Authorization: `Bearer ${seed.apiKeys.mcpProjectAdmin}` };
const stacksUrl = `/api/state-iac/stacks?projectId=${seed.primaryProjectId}`;

test('an mcp key gets 403 on the vault, even for a Project Admin', async ({ request }) => {
  const read = await request.get(`/api/vault/secret/any-key?projectId=${seed.primaryProjectId}`, {
    headers: mcp,
  });
  expect(read.status()).toBe(403);
  expect((await read.json()).code).toBe('forbidden');

  const create = await request.post('/api/vault/secret', {
    headers: mcp,
    data: { projectId: seed.primaryProjectId, key: 'nope', values: { dev: 'x' } },
  });
  expect(create.status()).toBe(403);
  expect((await create.json()).code).toBe('forbidden');

  const exported = await request.get(`/api/vault/export?projectId=${seed.primaryProjectId}`, {
    headers: mcp,
  });
  expect(exported.status()).toBe(403);
});

test('an mcp key reads with the permissions of its user', async ({ request }) => {
  const response = await request.get(stacksUrl, { headers: mcp });
  expect(response.status()).toBe(200);
});

test('a personal api key (not mcp) still has no permissions', async ({ request }) => {
  const response = await request.get(stacksUrl, {
    headers: { Authorization: `Bearer ${seed.apiKeys.personalProjectAdmin}` },
  });
  expect(response.status()).toBe(403);
});

test('an mcp key reads Code Report services and vulnerabilities', async ({ request }) => {
  const services = await request.get(
    `/api/code-report/services?projectId=${seed.primaryProjectId}`,
    { headers: mcp },
  );
  expect(services.status()).toBe(200);
  const vulnerabilities = await request.get(
    `/api/code-report/services/${seed.seededServiceId}/vulnerabilities`,
    { headers: mcp },
  );
  expect(vulnerabilities.status()).toBe(200);
});

test('an mcp key lists the primary project in /api/projects', async ({ request }) => {
  const response = await request.get('/api/projects', { headers: mcp });
  expect(response.status()).toBe(200);
  const { items } = await response.json();
  expect(items.map((project: { id: string }) => project.id)).toContain(seed.primaryProjectId);
});
