import { getServiceApi } from '#lib/server/code-report/api';

// GET /api/code-report/services/[id]: last analysis, policy result and linked monitors
export const GET = ({ params, locals }) => getServiceApi(locals, params.id);
