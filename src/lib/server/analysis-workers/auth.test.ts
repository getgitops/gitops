import { describe, expect, it, vi } from 'vitest';

vi.mock('$app/env/private', () => ({}));

const { verifyAnalysisWorker, isInternalAnalysisRequest } = await import('./auth');

const request = (headers: Record<string, string>) =>
  new Request('http://gitops.local/api/internal/analysis-jobs/claim', { method: 'POST', headers });
const good = { authorization: 'Bearer secret-token', 'x-worker-id': 'worker-1' };

describe('verifyAnalysisWorker', () => {
  it('answers 503 workers_not_configured without a token, whatever the request carries', async () => {
    const result = verifyAnalysisWorker(request(good), null);
    expect('response' in result && result.response.status).toBe(503);
    expect('response' in result && (await result.response.json())).toEqual({
      error: 'workers_not_configured',
    });
  });

  it('requires the exact bearer token (401)', () => {
    const cases: Record<string, string>[] = [
      {},
      { 'x-worker-id': 'w' },
      { ...good, authorization: 'Bearer nope' },
      { ...good, authorization: 'secret-token' },
    ];
    for (const headers of cases) {
      const result = verifyAnalysisWorker(request(headers), 'secret-token');
      expect('response' in result && result.response.status).toBe(401);
    }
  });

  it('requires a valid X-Worker-Id (400)', () => {
    for (const id of ['', 'has space', 'a'.repeat(65), 'semi;colon', 'ñ']) {
      const result = verifyAnalysisWorker(request({ ...good, 'x-worker-id': id }), 'secret-token');
      expect('response' in result && result.response.status).toBe(400);
    }
  });

  it('lets a valid worker through and exposes its id', () => {
    expect(
      verifyAnalysisWorker(request({ ...good, 'x-worker-id': 'w.1:eu-west_2' }), 'secret-token'),
    ).toEqual({
      workerId: 'w.1:eu-west_2',
    });
  });

  it('only covers /api/internal/analysis-jobs/**', () => {
    expect(isInternalAnalysisRequest('/api/internal/analysis-jobs/claim')).toBe(true);
    expect(isInternalAnalysisRequest('/api/internal/analysis-jobs/abc/token')).toBe(true);
    expect(isInternalAnalysisRequest('/api/internal/monitoring/lease')).toBe(false);
    expect(isInternalAnalysisRequest('/api/code-report/scan')).toBe(false);
  });
});
