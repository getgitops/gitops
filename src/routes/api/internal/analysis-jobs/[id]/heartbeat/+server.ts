import { analysisWorkerService } from '#modules/git-providers';
import { workerIdOf } from '#lib/server/analysis-workers/auth';
import { failure, ok } from '#lib/server/analysis-workers/responses';

export async function POST({ request, params }) {
  const result = await analysisWorkerService.heartbeat(params.id, workerIdOf(request));
  return result.ok ? ok(result.value) : failure(result.error, result.detail);
}
