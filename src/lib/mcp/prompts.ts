// Prompts de ejemplo para el agente (MCP). Lógica pura: reciben un traductor para que el texto
// salga en el idioma del usuario y los slugs reales (`org/proyecto[/servicio]`) como datos.
// El MCP actúa con los permisos del usuario y nunca llega al vault, así que no hay prompts de vault.

export type Translate = (id: string, options?: { values?: Record<string, unknown> }) => string;

export type AgentPrompt = { id: string; text: string };

export type ProjectPromptContext = {
  organizationSlug: string;
  projectSlug: string;
  /** Módulo activo en el proyecto y el usuario tiene permiso de lectura. */
  codeReport: boolean;
  monitoring: boolean;
  /** Servicio de Code Report del que hablar (el de más riesgo, o el primero), si hay. */
  serviceSlug: string | null;
  /** El proyecto ya tiene monitores. */
  hasMonitors: boolean;
  /** Puede crear monitores (el agente actúa con sus permisos). */
  canCreateMonitor: boolean;
};

export const MAX_PROJECT_PROMPTS = 3;
export const EXAMPLE_MONITOR_URL = 'https://example.com';

/** `org/proyecto` o `org/proyecto/servicio`. */
export function slugPath(...parts: (string | null | undefined)[]): string {
  return parts.filter(Boolean).join('/');
}

/**
 * Hasta tres prompts, solo de módulos activos con permiso de lectura. El orden alterna módulos
 * para que la card enseñe cosas distintas antes de repetir uno.
 */
export function buildProjectPrompts(context: ProjectPromptContext, t: Translate): AgentPrompt[] {
  const project = slugPath(context.organizationSlug, context.projectSlug);
  const service = context.serviceSlug ? slugPath(project, context.serviceSlug) : null;
  const prompt = (id: string, values: Record<string, unknown>): AgentPrompt => ({
    id,
    text: t(`mcp.prompts.${id}`, { values }),
  });

  const prompts: (AgentPrompt | null)[] = [
    context.codeReport ? prompt('projectVulnerabilities', { project }) : null,
    context.monitoring && context.hasMonitors ? prompt('projectMonitors', { project }) : null,
    context.monitoring && !context.hasMonitors && context.canCreateMonitor
      ? prompt('createMonitor', { project, url: EXAMPLE_MONITOR_URL })
      : null,
    context.codeReport && service ? prompt('serviceFix', { service }) : null,
    context.codeReport && service ? prompt('serviceCves', { service }) : null,
  ];

  return prompts
    .filter((entry): entry is AgentPrompt => entry !== null)
    .slice(0, MAX_PROJECT_PROMPTS);
}

/** "Actualiza las dependencias vulnerables de `org/proyecto/servicio`…" (detalle de servicio de Code Report). */
export function updateVulnerablePrompt(
  t: Translate,
  context: { organizationSlug: string; projectSlug: string; serviceSlug: string },
): string {
  const service = slugPath(context.organizationSlug, context.projectSlug, context.serviceSlug);
  return t('mcp.prompts.updateVulnerable', { values: { service } });
}

/** "Crea un monitor para <url> en `org/proyecto`" (estado vacío de Monitoring). */
export function createMonitorPrompt(
  t: Translate,
  context: { organizationSlug: string; projectSlug: string; url?: string },
): string {
  const project = slugPath(context.organizationSlug, context.projectSlug);
  return t('mcp.prompts.createMonitor', {
    values: { project, url: context.url ?? EXAMPLE_MONITOR_URL },
  });
}

/** "¿Me afecta <CVE> en la organización `org`?" (detalle de un CVE). */
export function cveAffectsPrompt(
  t: Translate,
  context: { organizationSlug: string; cveId: string },
): string {
  return t('mcp.prompts.cveAffects', {
    values: { cve: context.cveId, organization: context.organizationSlug },
  });
}
