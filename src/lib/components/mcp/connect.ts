/** Comando de Claude Code / VS Code para añadir GitOps como servidor MCP (OAuth, sin clave). */
export function claudeCodeCommand(url: string): string {
  return `claude mcp add --transport http --scope user gitops ${url}`;
}
