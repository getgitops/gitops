import { getStatus } from '#lib/server/monitoring/api';

// GET /api/monitoring/status?projectId=… (`project:monitoring:monitors:read`)
export const GET = ({ url, locals }) => getStatus(locals, url);
