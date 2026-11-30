import { getCve } from '#lib/server/cve-feed/api';

// GET /api/cves/[cve]?organizationId=…: a CVE of the organization's feed (by id or alias)
export const GET = ({ url, locals, params }) => getCve(locals, url, params.cve);
