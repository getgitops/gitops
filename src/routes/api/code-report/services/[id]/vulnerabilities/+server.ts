import { listVulnerabilitiesApi } from '#lib/server/code-report/api';

// GET /api/code-report/services/[id]/vulnerabilities?severity=&fixable=&limit=&cursor=
export const GET = ({ params, url, locals }) => listVulnerabilitiesApi(locals, params.id, url);
