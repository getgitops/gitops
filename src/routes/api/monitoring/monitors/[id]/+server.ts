import { getMonitor } from '#lib/server/monitoring/api';

// GET /api/monitoring/monitors/[id] (`project:monitoring:monitors:read`)
export const GET = ({ params, locals }) => getMonitor(locals, params.id);
