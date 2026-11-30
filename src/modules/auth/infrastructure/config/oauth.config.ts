import * as env from '$app/env/private';
import { parseOAuthResources } from '../../domain/oauth.domain';

/** MCP resource URLs allowed by `MCP_OAUTH_RESOURCES`; empty means OAuth is off. Read on every call. */
export function readOAuthResources(): string[] {
  return parseOAuthResources(env.MCP_OAUTH_RESOURCES);
}
