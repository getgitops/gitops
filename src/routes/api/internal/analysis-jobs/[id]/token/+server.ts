import { analysisWorkerService } from '#modules/git-providers';
import { workerIdOf } from '#lib/server/analysis-workers/auth';
import { failure, ok } from '#lib/server/analysis-workers/responses';

/** A clone token for the job's repository. Never logged; `no-store`. */
export async function POST({ request, params }) {
  const result = await analysisWorkerService.issueToken(params.id, workerIdOf(request));
  return result.ok ? ok(result.value) : failure(result.error, result.detail);
}
