import { listServicesApi } from '#lib/server/code-report/api';

// GET /api/code-report/services?projectId=…&limit=&cursor=: services with their last analysis summary
export const GET = ({ url, locals }) => listServicesApi(locals, url);
