import { json } from '@sveltejs/kit';
import type { WorkerFailure } from '#modules/git-providers';

/** Same ceiling as the biggest scan result we accept (Syft / Trivy reports are large). */
export const MAX_BODY_BYTES = 25 * 1024 * 1024;

const STATUS: Record<WorkerFailure, number> = {
  lease_lost: 409,
  unknown_tool: 400,
  invalid_request: 400,
  already_reported: 409,
  repository_unavailable: 409,
  provider_unavailable: 502,
  provider_refused: 422,
};

export function failure(error: WorkerFailure, detail?: string) {
  return json(
    { error, ...(detail && { detail }) },
    { status: STATUS[error], headers: { 'cache-control': 'no-store' } },
  );
}

/** The JSON body (`{}` when empty), or a ready response: 413 too big, 400 not an object. */
export async function readJsonBody(
  request: Request,
): Promise<{ body: Record<string, unknown> } | { response: Response }> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > MAX_BODY_BYTES) {
    return { response: json({ error: 'payload_too_large' }, { status: 413 }) };
  }
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) {
    return { response: json({ error: 'payload_too_large' }, { status: 413 }) };
  }
  if (!text.trim()) return { body: {} };
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { body: parsed as Record<string, unknown> };
    }
  } catch {
    // falls through
  }
  return { response: failure('invalid_request', 'body') };
}

export function ok(value: unknown) {
  return json(value, { headers: { 'cache-control': 'no-store' } });
}
