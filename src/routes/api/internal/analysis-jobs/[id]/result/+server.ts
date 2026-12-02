import { analysisWorkerService } from '#modules/git-providers';
import { workerIdOf } from '#lib/server/analysis-workers/auth';
import { failure, ok, readJsonBody } from '#lib/server/analysis-workers/responses';

/** The result (or failure) of one tool of the job. */
export async function POST({ request, params }) {
  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const result = await analysisWorkerService.saveResult(
    params.id,
    workerIdOf(request),
    parsed.body,
  );
  return result.ok ? ok(result.value) : failure(result.error, result.detail);
}
