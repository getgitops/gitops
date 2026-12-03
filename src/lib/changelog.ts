export type ChangelogEntry = {
  version: string;
  date: string;
  es: {
    title: string;
    summary: string;
    changes: string[];
  };
  en: {
    title: string;
    summary: string;
    changes: string[];
  };
};

export const changelog: ChangelogEntry[] = [
  {
    version: '1.11.2',
    date: '2026-12-03',
    es: {
      title: 'Más rendimiento en la base de datos',
      summary: 'Las lecturas y escrituras de GitDB bloquean mucho menos el servidor.',
      changes: [
        'Guardar y consultar datos es hasta 10 veces más rápido en tablas grandes.',
        'Menos commits vacíos en el repositorio de datos.',
      ],
    },
    en: {
      title: 'Faster database',
      summary: 'GitDB reads and writes block the server far less.',
      changes: [
        'Saving and querying data is up to 10 times faster on large tables.',
        'Fewer empty commits in the data repository.',
      ],
    },
  },
  {
    version: '1.11.1',
    date: '2026-12-03',
    es: {
      title: 'GitOps más rápido',
      summary: 'Las subidas de análisis ya no ralentizan el resto de la aplicación.',
      changes: [
        'Los resultados completos de los análisis se guardan aparte y comprimidos.',
        'Se conservan los resultados completos de los 10 últimos análisis por servicio y herramienta; los anteriores mantienen su resumen.',
      ],
    },
    en: {
      title: 'A faster GitOps',
      summary: 'Analysis uploads no longer slow down the rest of the application.',
      changes: [
        'Full analysis results are stored separately and compressed.',
        'Full results are kept for the last 10 analyses per service and tool; older ones keep their summary.',
      ],
    },
  },
  {
    version: '1.11.0',
    date: '2026-12-03',
    es: {
      title: 'Enlaza tus servicios a GitHub',
      summary:
        'Los servicios que ya tenías con el CLI o la GitHub Action se pueden enlazar a su repositorio sin crear uno nuevo.',
      changes: [
        'Nueva sección «Repositorio» en la pestaña «Ajustes» del servicio para enlazarlo con un repositorio de GitHub.',
        '«Añadir repositorios» reutiliza el servicio del proyecto que tenga el mismo nombre en lugar de crear otro.',
        'Corregido el error «Project not found» al borrar un servicio.',
      ],
    },
    en: {
      title: 'Link your services to GitHub',
      summary:
        'Services you already had with the CLI or the GitHub Action can be linked to their repository without creating a new one.',
      changes: [
        'New “Repository” section in the service “Settings” tab to link it to a GitHub repository.',
        '“Add repositories” reuses the project service with the same name instead of creating another one.',
        'Fixed the “Project not found” error when deleting a service.',
      ],
    },
  },
  {
    version: '1.10.0',
    date: '2026-12-03',
    es: {
      title: 'Conecta GitHub y analiza en cada push',
      summary:
        'Conecta tus cuentas de GitHub, elige repositorios y GitOps los analiza en cada push, sin tocar tu CI.',
      changes: [
        'Ajustes de la organización → Integraciones: conecta una o varias cuentas de GitHub y sincroniza sus repositorios.',
        '«Añadir repositorios» en Code Report crea un servicio por repositorio y lanza el primer análisis.',
        'Ramas y herramientas por defecto en la organización, con ajustes propios en la nueva pestaña «Ajustes» del servicio.',
        '«Analizar ahora», historial de ejecuciones y alertas cuando una conexión o un repositorio dejan de estar disponibles.',
      ],
    },
    en: {
      title: 'Connect GitHub and analyze on every push',
      summary:
        'Connect your GitHub accounts, pick repositories and GitOps analyzes them on every push, without touching your CI.',
      changes: [
        'Organization settings → Integrations: connect one or more GitHub accounts and sync their repositories.',
        '“Add repositories” in Code Report creates one service per repository and runs the first analysis.',
        'Default branches and tools at organization level, with per-service overrides in the new service “Settings” tab.',
        '“Analyze now”, run history and alerts when a connection or a repository is no longer available.',
      ],
    },
  },
  {
    version: '1.9.0',
    date: '2026-12-01',
    es: {
      title: 'Conecta tu agente IA en un clic',
      summary:
        'Conecta Claude a GitOps desde cualquier pantalla y pregúntale por tus servicios con prompts listos para copiar.',
      changes: [
        '«Conectar con IA» en el menú de cuenta y en ⌘K, con los pasos para Claude.ai y Claude Code.',
        'Nueva sección «Agentes IA conectados» en tu perfil para ver y revocar tus conexiones.',
        'Card «Pregúntale a tu agente» en el dashboard del proyecto y atajos en Code Report, Monitoring y CVEs.',
      ],
    },
    en: {
      title: 'Connect your AI agent in one click',
      summary:
        'Connect Claude to GitOps from any screen and ask about your services with ready-to-copy prompts.',
      changes: [
        '“Connect with AI” in the account menu and in ⌘K, with the steps for Claude.ai and Claude Code.',
        'New “Connected AI agents” section in your profile to see and revoke your connections.',
        '“Ask your agent” card on the project dashboard and shortcuts in Code Report, Monitoring and CVEs.',
      ],
    },
  },
  {
    version: '1.8.0',
    date: '2026-11-30',
    es: {
      title: 'Conecta el MCP de GitOps con OAuth',
      summary:
        'Añade GitOps como conector en Claude.ai o en Claude Code iniciando sesión, sin copiar claves.',
      changes: [
        'Conector personalizado en Claude.ai con la URL https://mcp.cloud.getgitops.com/mcp: inicias sesión en GitOps y aceptas el acceso.',
        'Cada conexión aparece en tu perfil con la etiqueta «OAuth» y la puedes revocar cuando quieras.',
        'Las claves MCP que ya tienes siguen funcionando igual.',
      ],
    },
    en: {
      title: 'Connect the GitOps MCP with OAuth',
      summary:
        'Add GitOps as a connector in Claude.ai or Claude Code by signing in, without copying keys.',
      changes: [
        'Custom connector in Claude.ai with the URL https://mcp.cloud.getgitops.com/mcp: sign in to GitOps and allow access.',
        'Each connection shows up in your profile with an “OAuth” badge and can be revoked at any time.',
        'Your existing MCP keys keep working as before.',
      ],
    },
  },
  {
    version: '1.7.0',
    date: '2026-11-30',
    es: {
      title: 'Servidor MCP para agentes IA',
      summary:
        'Conecta Claude Code a GitOps: tu agente puede consultar el Code Report, el monitoring y los CVEs de tus servicios, y crear monitores, con tus permisos y sin acceso al vault.',
      changes: [
        'Claves de API «Para MCP / agentes IA» en tu perfil, con el comando `claude mcp add` y el `.mcp.json` listos para copiar.',
        'Una clave MCP actúa con tus permisos en todas tus organizaciones, nunca accede al vault y aparece en la auditoría como `mcp:<clave>`.',
        'Nuevos endpoints de la API para proyectos, Code Report, vulnerabilidades, monitoring y el feed de CVEs.',
        'Servidor MCP en mcp.cloud.getgitops.com con tools para el estado de un servicio, sus CVEs y sus monitores.',
      ],
    },
    en: {
      title: 'MCP server for AI agents',
      summary:
        'Connect Claude Code to GitOps: your agent can check the Code Report, monitoring and CVEs of your services, and create monitors, with your permissions and no Vault access.',
      changes: [
        '“For MCP / AI agents” API keys in your profile, with the `claude mcp add` command and the `.mcp.json` ready to copy.',
        'An MCP key acts with your permissions in all your organizations, never reaches the Vault and shows up in the audit log as `mcp:<key>`.',
        'New API endpoints for projects, Code Report, vulnerabilities, monitoring and the CVE feed.',
        'MCP server at mcp.cloud.getgitops.com with tools for the state of a service, its CVEs and its monitors.',
      ],
    },
  },
  {
    version: '1.6.0',
    date: '2026-11-27',
    es: {
      title: 'CVEs por tecnología y alertas en Slack',
      summary:
        'Sigue los CVEs que se publican para las tecnologías que usa tu organización, aunque todavía no estén en ningún análisis, y recibe las alertas también en Slack.',
      changes: [
        'Nueva pestaña «CVEs por tecnología» junto a «Mis CVEs», con el feed de OSV, NVD, CISA KEV y EPSS.',
        'Elige qué tecnologías sigue la organización desde un catálogo, añade paquetes o CPE propios y acepta sugerencias sacadas de tus análisis.',
        'Marca «Te afecta» cuando un CVE del feed también aparece en tus proyectos.',
        'Eventos de CVE nuevo, escalado, con fix o que afecta a un proyecto, listos para tus alertas.',
        'Canal de notificación Slack (Incoming Webhook con Block Kit), con idioma por canal y el detalle de qué cambió.',
      ],
    },
    en: {
      title: 'CVEs by technology and Slack alerts',
      summary:
        'Follow the CVEs published for the technologies your organization uses, even before they show up in a scan, and get your alerts in Slack too.',
      changes: [
        'New “CVEs by technology” tab next to “My CVEs”, fed by OSV, NVD, CISA KEV and EPSS.',
        'Choose the technologies your organization follows from a catalog, add your own packages or CPEs and accept suggestions from your scans.',
        '“Affects you” flag when a feed CVE also shows up in your projects.',
        'Events for new, escalated, fixed and project-affecting CVEs, ready for your alerts.',
        'Slack notification channel (Incoming Webhook with Block Kit), with a language per channel and details of what changed.',
      ],
    },
  },
  {
    version: '1.5.0',
    date: '2026-11-27',
    es: {
      title: 'State IaC: el estado de Pulumi de tus proyectos',
      summary:
        'Nuevo módulo para ver los stacks de Pulumi que guardas en GCS o S3: recursos, outputs, historial de despliegues y qué cambió entre versiones.',
      changes: [
        'Backends de estado por organización (GCS, S3 y compatibles), en solo lectura y con credenciales cifradas.',
        'Asigna cada proyecto de Pulumi a un proyecto de GitOps: cada proyecto ve solo sus stacks.',
        'Dashboard por stack con salud, recursos, último despliegue, tasa de éxito y avisos.',
        'Árbol de recursos con filtros, historial de despliegues y diff entre dos versiones del estado, sin revelar nunca los secretos.',
        'Alertas: destinatarios de email externos con verificación y canales webhook firmados con HMAC.',
      ],
    },
    en: {
      title: 'State IaC: the Pulumi state of your projects',
      summary:
        'A new module to see the Pulumi stacks you keep in GCS or S3: resources, outputs, deployment history and what changed between versions.',
      changes: [
        'Organization state backends (GCS, S3 and compatible), read-only and with encrypted credentials.',
        'Assign each Pulumi project to a GitOps project: every project only sees its own stacks.',
        'Per-stack dashboard with health, resources, last deployment, success rate and warnings.',
        'Resource tree with filters, deployment history and a diff between two versions of the state that never reveals secrets.',
        'Alerts: verified external email recipients and HMAC-signed webhook channels.',
      ],
    },
  },
  {
    version: '1.4.0',
    date: '2026-11-24',
    es: {
      title: 'Monitoring: uptime de tus servicios',
      summary:
        'Nuevo módulo para vigilar tus URLs cada minuto, con uptime, latencia e incidencias enlazados a tus servicios.',
      changes: [
        'Monitores HTTP con método, headers y body cifrados, enlazados con servicios de Code Report.',
        'Dashboard con barras de estado, uptime 24 h / 7 d / 30 d / 90 d y gráfica de tiempo de respuesta.',
        'Incidencias automáticas y alertas por email cuando un monitor cae, se degrada o se recupera.',
        'Workers escalables: integrado por defecto o dedicados con `bun run worker`.',
        'Página de arranque mientras GitOps se inicia y correcciones en CVEs y la barra lateral.',
      ],
    },
    en: {
      title: 'Monitoring: uptime for your services',
      summary:
        'A new module that checks your URLs every minute, with uptime, latency and incidents linked to your services.',
      changes: [
        'HTTP monitors with method, encrypted headers and body, linked to Code Report services.',
        'Dashboard with status bars, uptime 24 h / 7 d / 30 d / 90 d and a response time chart.',
        'Automatic incidents and email alerts when a monitor goes down, degrades or recovers.',
        'Scalable workers: embedded by default or dedicated with `bun run worker`.',
        'Startup page while GitOps boots, plus CVE and sidebar fixes.',
      ],
    },
  },
  {
    version: '1.3.6',
    date: '2026-11-20',
    es: {
      title: 'Alertas, eventos y nuevas opciones de acceso',
      summary: 'Esta versión amplía la monitorización y las opciones de comunicación de GitOps.',
      changes: [
        'Gestión de alertas con condiciones configurables y destinatarios.',
        'Motor de alertas por email con plantillas y cola con reintentos.',
        'Registro de eventos de organización y proyecto con reconocimiento.',
        'Mejoras de acceso y compatibilidad con Google SSO.',
      ],
    },
    en: {
      title: 'Alerts, events and more access options',
      summary: 'This release expands monitoring and communication options in GitOps.',
      changes: [
        'Alert management with configurable conditions and recipients.',
        'Email alert engine with templates and a retry queue.',
        'Organization and project event log with acknowledgements.',
        'Access improvements and Google SSO compatibility.',
      ],
    },
  },
];

export function getChangelogEntry(version: string): ChangelogEntry | null {
  return changelog.find((entry) => entry.version === version) ?? null;
}

export function shouldShowWhatsNew(currentVersion: string, seenVersion: string | null): boolean {
  return getChangelogEntry(currentVersion) !== null && seenVersion !== currentVersion;
}
