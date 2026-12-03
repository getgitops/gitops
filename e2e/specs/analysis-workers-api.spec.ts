import { test, expect } from '@playwright/test';
import { E2E_ANALYSIS_WORKER_TOKEN, E2E_BASE_URL } from '../global-setup';

const worker = {
  authorization: `Bearer ${E2E_ANALYSIS_WORKER_TOKEN}`,
  'x-worker-id': 'e2e-worker',
  'content-type': 'application/json',
};
const call = (path: string, headers: Record<string, string>, body: unknown = {}) =>
  fetch(`${E2E_BASE_URL}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

test.describe('analysis worker credential', () => {
  test('authenticates only on /api/internal/analysis-jobs/**', async () => {
    expect((await call('/api/internal/analysis-jobs/claim', {})).status).toBe(401);
    expect(
      (await call('/api/internal/analysis-jobs/claim', { ...worker, 'x-worker-id': 'bad id' }))
        .status,
    ).toBe(400);
    // no work queued: 204
    expect((await call('/api/internal/analysis-jobs/claim', worker)).status).toBe(204);
    expect((await call('/api/internal/analysis-jobs/nope/heartbeat', worker)).status).toBe(409);
  });

  test('is useless as an API key or anywhere else', async () => {
    for (const path of [
      '/api/code-report/services',
      '/api/code-report/scan',
      '/api/internal/monitoring/lease',
      '/api/vault',
    ]) {
      const response = await call(path, worker);
      expect([401, 403], path).toContain(response.status);
    }
    const page = await fetch(`${E2E_BASE_URL}/org`, { headers: worker, redirect: 'manual' });
    expect(page.status).not.toBe(200);
  });
});
