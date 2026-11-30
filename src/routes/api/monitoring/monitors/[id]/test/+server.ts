import { testMonitor } from '#lib/server/monitoring/api';

// POST /api/monitoring/monitors/[id]/test (`project:monitoring:monitors:test`)
export const POST = ({ params, locals }) => testMonitor(locals, params.id);
