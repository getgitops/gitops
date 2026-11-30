import { getWatchlist } from '#lib/server/cve-feed/api';

// GET /api/cves/watchlist: see #lib/server/cve-feed/api (docs/adr/0005-mcp-server.md)
export const GET = ({ url, locals }) => getWatchlist(locals, url);
