# Changelog

## 1.11.2 — 2026-12-03

- GitDB 0.12.0 (#181): las escrituras ya no vuelven a parsear el fichero anterior, el formato es de
  una fila por línea, la caché no clona la tabla entera (`select` copia solo el resultado), el diff de
  auditoría compara solo las filas que cambian y los commits se agrupan. El auto-commit periódico ya
  no lanza git si no hay cambios. En una tabla de 98 MB, insertar o actualizar una fila pasa de ~1,5 s
  a ~150 ms de bloqueo, y un select por id de ~750 ms a ~0 ms.

## 1.11.1 — 2026-12-03

- Rendimiento (#180): la salida bruta de Trivy, Syft y Gitleaks sale de `code_report_analyses` a
  `code_report_analysis_results` (gzip + base64, unas 8 veces menos). Las listas, el dashboard y el
  historial ya no la leen. Cada subida de CI ya no reescribe una tabla de cientos de MB, lo que
  bloqueaba el servidor durante segundos.
- Retención `CODE_REPORT_RESULTS_KEEP` (10 por defecto) de resultados brutos por servicio y
  herramienta. Los análisis anteriores conservan su resumen. Repositorio GitDB opcional para
  resultados: `CODE_REPORT_RESULTS_GITDB_*`. Migración automática al arrancar y script
  `bun run code-report:migrate-results`.
- Menos escrituras en GitDB: `api_keys.lastUsedAt` como mucho cada 10 min, los roles de cluster y el
  snapshot de monitoring solo se escriben si cambian, y la sincronización de repositorios se hace en lote.

## 1.11.0 — 2026-12-03

- Enlazar servicios existentes a repositorios de GitHub (#179): los servicios creados con el CLI o la
  Action tienen la sección «Repositorio» en la pestaña «Ajustes» para enlazarlos con un repositorio
  del catálogo (con el repositorio sugerido si el nombre coincide). Conservan slug e historial y se
  lanza el análisis inicial.
- «Añadir repositorios» enlaza el repositorio a un servicio del proyecto sin repositorio con el mismo
  slug (o nombre) en lugar de crear otro con sufijo; el modal lo avisa antes de confirmar.
- Corregido: borrar un servicio, quitar su repositorio o subir un análisis desde el detalle del
  servicio fallaban con «Project not found».

## 1.10.0 — 2026-12-03

- Descubrimiento de repositorios (épica #150, ADR 0007): conecta GitHub una vez y analiza los
  repositorios elegidos en cada push, sin tocar el CI. El CLI y la GitHub Action siguen funcionando.
- Conexiones de GitHub (#152, #153, #154): GitHub App con permisos de solo lectura (`Contents`,
  `Metadata`), varias conexiones por proveedor y organización, verificación de propiedad con OAuth
  durante la instalación y webhook firmado (`X-Hub-Signature-256`) con idempotencia. Variables
  `GITHUB_APP_*`; manifest en `docs/github-app/`. Permisos `organization:integrations:*`.
- Catálogo y asignación (#155): sincronización de los repositorios de cada conexión en
  Ajustes → Integraciones, y asignación a proyectos con un servicio por repositorio (slug con
  sufijo si choca). Un repositorio retirado pasa a «desconectado» y conserva servicio e historial.
  Permisos `project:codereport:repositories:*`.
- Settings de análisis (#156): ramas (con globs) y herramientas por defecto de la organización, con
  override por servicio y opción de desactivar el análisis en push.
- Cola y «Analizar ahora» (#158): cola de análisis en memoria con prioridad
  `manual` > `push` > `initial_sync`, coalescing por servicio y rama y análisis inicial al asignar.
  Los análisis tienen `trigger` (`ci`, `push`, `manual`, `initial_sync`). Un reinicio pierde los
  jobs en cola y marca los en curso como interrumpidos: GitOps corre en una sola réplica.
  Variables `ANALYSIS_WORKERS_ENABLED`, `ANALYSIS_INITIAL_SYNC_CONCURRENCY` y `ANALYSIS_QUEUE_MAX`.
- API de workers, `gitops-worker` y `@getgitops/scanner` (#157, #159, #160): API interna `/api/internal/analysis-jobs/**`
  (claim, heartbeat, token, result, complete, fail) con `ANALYSIS_WORKER_TOKEN`, y repo nuevo
  `getgitops/gitops-worker` (imagen `ghcr.io/getgitops/gitops-worker`) que clona en superficial y
  ejecuta Trivy, Syft y Gitleaks (`--redact`) con el mismo paquete `@getgitops/scanner` que el CLI. `BODY_SIZE_LIMIT` de 25 MB en la imagen.
- UI de discovery (#161): resumen al crear servicios, badge de origen, historial de ejecuciones y
  onboarding.
- Eventos y alertas (#162): eventos `git_provider.connection.*` y `git_provider.repository.*`
  utilizables como condiciones de alerta.
- Pestaña «Ajustes» en el detalle del servicio con el análisis automático, herramientas en cards y la
  rama efectiva visible (rama por defecto del repo o patrones heredados de la organización) (#178).
- Documentación (#165): páginas «Conectar GitHub» y «GitHub App y workers» en gitops-web.

## 1.9.0 — 2026-12-01

- Conectar agentes IA (#142): modal «Conectar Claude» (Claude.ai y Claude Code) accesible desde el
  menú de cuenta y la paleta ⌘K, badge «MCP conectado» y sección «Agentes IA conectados» en
  `/profile` (conexiones OAuth y claves MCP manuales). Revocar una clave pide confirmación.
  Nueva variable pública `PUBLIC_MCP_URL`; sin ella no se muestra ninguna promoción del MCP.
- Card «Pregúntale a tu agente» en el overview del proyecto, con prompts personalizados (#143).
- Atajos «Pregúntale a tu agente» en el detalle de servicio de Code Report, el estado vacío de
  Monitoring y el detalle de un CVE (#144).

## 1.8.0 — 2026-11-30

- OAuth 2.1 para el servidor MCP (#132, ADR 0006): GitOps actúa como Authorization Server
  (`/.well-known/oauth-authorization-server`, registro dinámico de clientes, Authorization Code +
  PKCE S256, refresh token con rotación y `/oauth/revoke`) para conectar el MCP desde Claude.ai y
  Claude Code sin copiar claves. Se activa con `MCP_OAUTH_RESOURCES`.
- Cada conexión OAuth es una clave MCP personal (access 1 h, refresh 30 días deslizante) que
  aparece en `/profile` con la etiqueta «OAuth» y se revoca desde ahí. Las claves MCP manuales
  siguen funcionando igual.
- `GET /api/whoami` para que el servidor MCP valide el token.

## 1.7.0 — 2026-11-30

- Servidor MCP para agentes IA (épica #122, ADR 0005): servicio aparte `getgitops/gitops-mcp`, sin
  estado, que solo usa la API pública reenviando la clave del usuario.
- Claves de API con `audience: 'mcp'`: personales, actúan con los permisos del usuario
  (most-specific-wins), 403 en `/api/vault/**` y denegación de `*:vault:*`, actor de auditoría
  `mcp:<clave>`, rate limit `MCP_RATE_LIMIT_PER_MINUTE` (120) y rechazo de usuarios desactivados.
  `cancanService.canApiKey()` pasa a ser asíncrono. UI en `/profile`.
- Endpoints nuevos: `GET /api/projects`, `/api/code-report/services[/id[/vulnerabilities]]`,
  `/api/monitoring/{monitors,status}`, `POST /api/monitoring/monitors[/id/test]` (sin cabeceras ni
  body para claves MCP) y `/api/cves/{watchlist,feed,[cve]}`, con errores normalizados
  `{ error, code, errors? }` y paginación por cursor (`#lib/server/api`).

## 1.6.0 — 2026-11-27

- Feed de CVEs por tecnología (`$modules/cve-feed`): pestañas «Mis CVEs» | «CVEs por tecnología»
  en `/org/<org>/cves`, con watchlist por organización, catálogo de tecnologías, entradas
  personalizadas (OSV o CPE) y sugerencias desde los análisis Trivy/SBOM. ADR 0004.
- Worker embebido con lease en GitDB y fuentes OSV, NVD 2.0 (`NVD_API_KEY` opcional), CISA KEV y
  EPSS. Solo guarda los CVEs que afectan a tecnologías seguidas, escribe por lotes y no escribe
  nada si no hay cambios; repositorio dedicado opcional (`CVE_FEED_GITDB_*`). Desactivado por
  defecto (`CVE_FEED_ENABLED`).
- Eventos `cve_feed.advisory.published|escalated|fix_available|affects_project`, deduplicados por
  organización, y permisos `organization:cves:feed:read|update`.
- Alertas: canal Slack (Incoming Webhook + Block Kit) con idioma por canal y detalle de cambios,
  sobre una base común para canales de chat con host fijo.

## 1.5.0 — 2026-11-27

- Módulo State IaC: backends de estado de Pulumi por organización (GCS, S3 y compatibles), en
  solo lectura y con credenciales cifradas (`GITDB_ENCRYPTION_KEY`). ADR 0003.
- Asignación de proyectos de Pulumi a proyectos de GitOps: cada proyecto ve solo sus stacks
  (`project:stateiac:*`); configuración en `organization:stateiac:backends:*`.
- Dashboard por stack (salud, recursos, último despliegue, éxito a 30 días, despliegues de 90
  días, avisos), árbol de recursos, outputs, historial y diff entre versiones del estado.
- Los secretos del estado se enmascaran al leerlo y nunca salen del servidor. Caché en memoria
  (`STATE_IAC_CACHE_SECONDS`) y límite de tamaño (`STATE_IAC_MAX_STATE_MB`).
- Alertas: destinatarios de email externos con verificación y dominios permitidos, base común de
  canales de notificación y canal webhook firmado con HMAC.

## 1.4.0 — 2026-11-24

- Módulo Monitoring: monitores HTTP (método, headers y body cifrados) enlazados con servicios de
  Code Report, con botón de prueba y comprobación cada 60 s por defecto.
- Dashboard de uptime con barras de estado, uptime 24 h / 7 d / 30 d / 90 d, latencia e
  incidencias; eventos `monitoring.monitor.*` disponibles para alertas.
- Workers sin estado y escalables (embebido o `bun run worker`) con una API interna de leases.
- Métricas en GitDB como incidencias y agregados por hora y por día, opcionalmente en un
  repositorio dedicado (`MONITORING_GITDB_REPOSITORY_URL`).
- Página «GitOps se está iniciando» mientras arranca el servidor, y correcciones en la vista de
  CVEs y en la barra lateral.

## 1.3.6 — 2026-11-20

- Gestión de alertas con condiciones configurables y destinatarios.
- Motor de alertas por email con plantillas y cola con reintentos.
- Registro de eventos de organización y proyecto con reconocimiento.
- Mejoras de acceso y compatibilidad con Google SSO.
