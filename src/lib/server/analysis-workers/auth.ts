import * as env from '$app/env/private';
import { hasBearerToken } from '../monitoring/internal-auth';

export const INTERNAL_ANALYSIS_PREFIX = '/api/internal/analysis-jobs/';
export const WORKER_ID_HEADER = 'x-worker-id';
export const WORKER_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,64}$/;

export function isInternalAnalysisRequest(pathname: string): boolean {
  return pathname.startsWith(INTERNAL_ANALYSIS_PREFIX);
}

/** `ANALYSIS_WORKER_TOKEN`, or `null` when workers are not configured. Read on every call. */
export function readAnalysisWorkerToken(): string | null {
  return env.ANALYSIS_WORKER_TOKEN?.trim() || null;
}

function json(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

/** The worker id of a request that passed `verifyAnalysisWorker`. */
export function workerIdOf(request: Request): string {
  return request.headers.get(WORKER_ID_HEADER)?.trim() ?? '';
}

/**
 * Authenticates a request to the internal analysis API: its own shared secret, never an API key or
 * a session.
 *
 * - No `ANALYSIS_WORKER_TOKEN`: 503 `workers_not_configured`.
 * - Wrong or missing bearer token: 401 (constant-time comparison).
 * - Missing or malformed `X-Worker-Id`: 400 `invalid_worker_id`.
 */
export function verifyAnalysisWorker(
  request: Request,
  workerToken: string | null,
): { response: Response } | { workerId: string } {
  if (!workerToken) return { response: json(503, 'workers_not_configured') };
  if (!hasBearerToken(request, workerToken)) return { response: json(401, 'invalid_worker_token') };
  const workerId = workerIdOf(request);
  if (!WORKER_ID_PATTERN.test(workerId)) return { response: json(400, 'invalid_worker_id') };
  return { workerId };
}
