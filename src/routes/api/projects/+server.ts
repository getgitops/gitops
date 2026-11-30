import { listProjectsApi } from '#lib/server/code-report/api';

// GET /api/projects?organizationId=…&limit=&cursor=: projects the caller can read, with their slugs
export const GET = ({ url, locals }) => listProjectsApi(locals, url);
