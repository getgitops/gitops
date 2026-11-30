import { listFeed } from '#lib/server/cve-feed/api';

// GET /api/cves/feed: see #lib/server/cve-feed/api (docs/adr/0005-mcp-server.md)
export const GET = ({ url, locals }) => listFeed(locals, url);
