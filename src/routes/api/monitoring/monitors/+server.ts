import { createMonitor, listMonitors } from '#lib/server/monitoring/api';

// GET /api/monitoring/monitors?projectId=…[&serviceId=…] (`project:monitoring:monitors:read`)
export const GET = ({ url, locals }) => listMonitors(locals, url);

// POST /api/monitoring/monitors (`project:monitoring:monitors:create`)
export const POST = ({ request, locals }) => createMonitor(locals, request);
