import { analysisWorkerService } from '#modules/git-providers';
import { workerIdOf } from '#lib/server/analysis-workers/auth';
import { ok, readJsonBody } from '#lib/server/analysis-workers/responses';

/** A worker asks for the next job. 204 when there is none or the workers are disabled. */
export async function POST({ request }) {
  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const claim = await analysisWorkerService.claim(
    workerIdOf(request),
    parsed.body.leaseSeconds as number,
  );
  return claim ? ok(claim) : new Response(null, { status: 204 });
}
