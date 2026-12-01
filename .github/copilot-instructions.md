# Instrucciones para GitHub Copilot

Estas instrucciones describen GitOps, un proyecto open source de plataforma interna construido
con SvelteKit. Mantener este archivo y `CLAUDE.md` equivalentes en arquitectura y comandos.

## Producto y stack

GitOps combina autenticacion y RBAC, organizaciones y proyectos, Open Report de seguridad y
visibilidad de Pulumi State. La ruta Vault es actualmente una base visual sin backend completo.

Google SSO es a nivel de sistema y se configura solo con variables de entorno
(`GOOGLE_SSO_CLIENT_ID`, `GOOGLE_SSO_CLIENT_SECRET` y, opcionales, `GOOGLE_SSO_ALLOWED_DOMAINS` y
`GOOGLE_SSO_AUTO_PROVISION`), leídas en cada request por `readGoogleSsoConfig()` desde
`src/modules/auth/infrastructure/config/google-sso.config.ts` en `GoogleSsoConfig`; nada se
persiste en GitDB. Si ambas credenciales están válidas, `/auth/login` muestra "Continuar con
Google" y `/org/<org>/settings/global` muestra Google SSO en solo lectura (sin exponer credenciales).
Una configuración inválida (credencial faltante, dominio inválido, inconsistencia en auto-provision)
se silencia como deshabilitada y se registra la razón; la UI nunca se rompe. `ssoService` en
`$modules/auth` ejecuta Authorization Code + PKCE (`/auth/sso/google/start` y
`/auth/sso/google/callback`, ambas sin sesión), verifica el ID token contra JWKS de Google con
`GoogleOidcClient` y autentica al usuario existente y no deshabilitado por `sub` o email verificado;
vincula el `sub` en `user.authProviders[]` y acepta invitaciones pendientes. Los dominios se
comprueban contra el claim `hd` de Workspace, no email. Con `GOOGLE_SSO_AUTO_PROVISION=true`
(requiere dominios permitidos), una cuenta Workspace desconocida recibe una cuenta GitOps User (`cluster-user`)
activa sin organización vía `userAccessService.provisionClusterUser()`. `user.disabled` solo lo
aplica Google sign-in. Templates de notificación (`src/notifications/`) se leen en tiempo de
ejecución. SAML es configuración solo.

- SvelteKit 2, Svelte 5, Vite 8 y TypeScript 6 strict
- Tailwind CSS 4 y `@lucide/svelte`
- Internacionalizacion con Paraglide JS (español e ingles)
- Bun como package manager
- GitDB como unica capa de persistencia
- Vitest, ESLint y Prettier
- Playwright para tests e2e de RBAC (`e2e/`)

Las variables de entorno se declaran en `src/env.ts` y se documentan en `.env.example`; Google SSO usa las
`GOOGLE_SSO_*` descritas arriba, "Add to Slack" usa `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET`, el comando
`/gitops` de Slack también necesita `SLACK_SIGNING_SECRET`, y los canales de Google Chat necesitan
`GOOGLE_CHAT_ENABLED=true` (desactivado por defecto, requiere reinicio). La app opcional de Google Chat también
necesita `GOOGLE_CHAT_APP_CREDENTIALS` y `GOOGLE_CHAT_APP_PROJECT_NUMBER`. En desarrollo, `DEV_ALLOWED_HOSTS`
(comma-separated) lista otros hosts de tunnel además de Cloudflare Quick Tunnels.

Comandos:

```bash
bun install
bun run dev
bun run build
bun run check
bun run lint
bun run test
bun run test:e2e
bun run test:e2e:ui
bun run format:check
```

Los tests usan Vitest con `bun run test`. No usar `bun test`: el runner nativo de Bun no carga
los aliases ni plugins de Vite/SvelteKit del proyecto.

Aliases de importación (`tsconfig.json`): Usar `$modules` para módulos de lógica de negocio,
`$lib` para componentes y utilidades compartidas, y rutas relativas para imports locales.
Ej: `import { userService } from '$modules/auth'` (no `../../modules/auth`).

`bun run test:e2e` ejecuta la suite RBAC de Playwright bajo `e2e/` (requiere
`bunx playwright install --with-deps chromium` una sola vez). `e2e/global-setup.ts` crea su
propio repositorio local GitDB descartable, siembra todas las personas de la matriz de permisos
e inicia el servidor dev contra él—nunca toca el repositorio configurado en `.env`. Las cookies
de sesión se emiten directamente (mismo esquema HMAC que `SessionService`), sin necesidad de
automatizar el login excepto en `e2e/specs/login.spec.ts`.

## Arquitectura

La logica vive en `src/modules/<module>/` con `domain/`, `application/`, `infrastructure/` e
`index.ts` como composition root. El `domain/` contiene entidades (`*.domain.ts`) y datos
centralizados (`*.data.ts`) para constantes: permisos de roles, defaults de proyecto, pesos de
riesgo y mapeos de herramientas. Los modulos actuales son `auth`, `config`, `organization`,
`projects`, `state-iac`, `code-report`, `vault`, `audit`, `alerts`, `monitoring` y `notifications`. Las rutas deben importar desde el `index.ts` publico.

GitDB es la unica fuente de verdad para usuarios, roles, API keys, organizaciones, proyectos,
metadata de storage y code reports. Se configura con `GITDB_REPOSITORY_URL` (URLs HTTPS o SSH
como `git@github.com:user/repo.git`, `git@bitbucket.org:team/repo.git`, o `git@gitlab.com:group/repo.git`)
y cada escritura es un commit auditable. Usar `getGitDb()` y `src/lib/database/schemas.ts`;
no añadir otra base de datos sin discutir la arquitectura y planificar la migracion. La imagen Docker
incluye `openssh-client` con fingerprints SSH preconfigurados para GitHub, Bitbucket y GitLab;
en produccion, asegurar que las credenciales SSH esten disponibles via `SSH_AUTH_SOCK` o directorio montado.

La variable `ORIGIN` fija el origen de la aplicacion (ej: `http://localhost:3000`) para que el
CSRF Origin check de SvelteKit no dependa del header Host, previniendo bypass en proxys.

## RBAC y seguridad

Los permisos usan `section:action` con scope global, de organizacion o de proyecto. Usar siempre
`can()` o `isAdmin()` desde `$modules/auth`; `locals.user.role` es un objeto, no el string
`admin`.

**Gating de permisos en UI:** En loaders de rutas, usar `cancanService.canSessionUser()` para verificar
permisos específicos y pasarlos a componentes como props (`canCreate`, `canUpdate`, `canDelete`) para
ocultar acciones que el usuario no puede realizar. El layout raíz (`+layout.server.ts`) calcula permisos
granulares de lectura para settings de org (proyectos, usuarios, roles, configuración global, backups, servidor-keys, audit)
y módulos de proyecto (vault, codereport, stateiac) combinándolos con lógica OR (`canReadProjectVault = canReadProjectVaultSecrets || canReadProjectVaultEnvironments`)
para obtener flags de lectura de alto nivel que se filtran en AppSidebar según acceso específico.

Roles por defecto en `src/modules/auth/domain/role-permissions.data.ts`. Los permisos incluyen scope
como prefijo (ej: `organization:projects:read`, `project:vault:secrets:all`) y se almacenan verbatim sin
transformaciones. Recursos de módulos tienen sub-permisos granulares (ej: `project:vault:secrets:read`, `project:vault:environments:read`):

- **GitOps Admin** (`cluster-admin`) — vault, openreport, stateiac (todos)
- **GitOps User** (`cluster-user`) — rol base sin permisos propios para acceso a nivel sistema
- **Organization Admin** — todos los permisos de org (proyectos, usuarios, roles, configuración global, backups, server-access-keys, audit)
- **Organization Developer** — solo read/create/update de proyectos
- **Project Admin** — metadata/usuarios/roles/server-keys/audit plus todos los permisos de módulos (vault, codereport, stateiac)
- **Project Developer/Viewer** — acceso granular a módulos con permisos diferenciados (solo lectura en Viewer)

Los permisos de organización se propagan a sus proyectos solo cuando no hay un assignment explícito a nivel de
proyecto. Un usuario con `organization:projects:read` puede satisfacer `project:project:read` en cualquier
proyecto—pero si tiene un rol específico del proyecto, ese assignment es autoritario y los permisos de org no
aplican (regla most-specific-wins). Permite delegación de autoridad granular con restricciones por-proyecto.

`canManageOrganization()` controla acceso al area `/settings`, mientras que `canViewOrganization()` incluye
tambien usuarios con acceso solo a proyectos bajo la organización (ven el overview pero no pueden acciones de org-scope).

**Alertas, destinatarios externos y canales de notificación:** `organization:alerts:read|update` y
`project:alerts:read|update` gestionan alertas por eventos; `organization:notifications:read|update`
gestionan destinatarios externos y canales. El módulo `$modules/notifications` maneja dominios permitidos,
canales de notificación (webhook, Slack, Google Chat), verificación y desuscripción. Los tipos de canal están
disponibles solo cuando están registrados (transport presente) y habilitados: Slack necesita credenciales OAuth
(`SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET`), Google Chat necesita `GOOGLE_CHAT_ENABLED=true`.
Cuando un tipo está deshabilitado, sus canales existentes no entregan nada y las alertas que solo usan esos canales
quedan pausadas hasta que se habilite. **Google Chat está desactivado por defecto** (requiere reinicio de GitOps).

**Conexión de canales:** `ChannelConnection` (`#lib/notifications/channel-connection.ts`) describe si un
canal entrega ahora o por qué no:
- `connected`: entregable
- `disabled`: deshabilitado manualmente
- `failures`: auto-deshabilitado tras 20 fallos consecutivos
- `integration_disabled`: su tipo está apagado en el entorno (Slack sin credenciales, Google Chat sin `GOOGLE_CHAT_ENABLED`),
  o la organización lo desconectó (ej: último workspace de Slack removido, app removida de un espacio de Chat)
- `unavailable`: sin transport

Cuando se remueve el último workspace de Slack, se deshabilitan sus canales (`disabledReason: 'integration'`);
al reinstalar, se re-habilitan. Igual ocurre cuando el app de Google Chat se remueve/añade de un espacio.

**Google Chat:** Canales con Incoming Webhook de un espacio. El admin de GitOps habilita con `GOOGLE_CHAT_ENABLED=true`
(deshabilitado por defecto, requiere reinicio). Luego, en cada espacio de Chat: nombre del espacio → Apps & integraciones →
Webhooks → Añadir webhook, copiar URL `https://chat.googleapis.com/v1/spaces/…/messages?…`, crear canal en GitOps con esa URL.
Los mensajes son Cards v2 con encabezado (alerta, resumen), ubicación (Org/Proyecto), fecha (UTC), cambios (si es evento update),
campos y botón "Ver en GitOps" (cuando `ORIGIN` está configurado). Los mensajes de una alerta se agrupan en un thread (`threadKey`).
El tipo se valida contra la URL (`validateGoogleChatWebhookUrl()`); 4xx no se reintenta y muestran como último error del canal.

**App opcional de Google Chat:** Permite elegir espacios en la UI en lugar de pegar URLs. Requiere `GOOGLE_CHAT_ENABLED=true`
más `GOOGLE_CHAT_APP_CREDENTIALS` (ruta/JSON/base64 de la JSON key de service account) y `GOOGLE_CHAT_APP_PROJECT_NUMBER`. Un admin:
(1) configura en Google Cloud (Chat API → Configuration, endpoint `<ORIGIN>/api/google-chat/events`), (2) establece las variables
y reinicia GitOps. Luego cada persona: (1) envía DM al app de Chat y abre el link para vincular su cuenta a su usurio de GitOps,
(2) añade el app a espacios desde la UI del espacio, (3) crea canales desde **Nuevo canal → Google Chat** (lista espacios del usuario).
Comando `/gitops` en Chat (registrar en Chat API → Configuration): `login` (link para vincular), `channel` (dialog nombre/idioma/org para
conectar espacio), `status` (cuenta vinculada y espacios conectados). Un espacio solo puede conectarse por un miembro suyo
(`canUseSpace()` verifica en Google en cada operación). Remover el app de un espacio deshabilita sus canales (`disabledReason:
'integration'`); añadirlo de nuevo los restaura. Endpoint `POST /api/google-chat/events` sin sesión verifica bearer token de Google
y responde con links signados o eventos de acción.

**Alertas pausadas:** `alertDelivery()` (`#lib/alerts/delivery.ts`, compartido cliente/servidor) dice si una
alerta es `live` (tiene recipients de email o ≥1 canal conectado) o `paused` (solo canales desconectados):
muestra como pausada en lista con icono Unplug y razón (ej "Slack desconectado"), se edita pero no se activa sin
destinos activos, resume automáticamente cuando un canal se conecta. `AlertService` rechaza añadir canal
desconectado (`channel_disconnected`) y crear/activar alerta sin destinos activos (`no_active_destination`).

En `/org/<org>/settings/alerts/settings` se abre un modal (`AlertSettingsPanel`) con tres tabs
(**Integraciones** / **Canales** / **Email externo**):

- **Integraciones:** Muestra estado de Slack: `available` si está configurado (`SLACK_CLIENT_ID` /
  `SLACK_CLIENT_SECRET`), `disabled` si falta alguno o `SLACK_SIGNING_SECRET`; comando `/gitops` requiere
  todos tres. Google Chat es `enabled` si `GOOGLE_CHAT_ENABLED=true`, `disabled` si no está configurado.
- **Canales:** Organizaciones crean canales (`NotificationChannelEntity` en GitDB) aquí; proyectos
  usan los canales de su organización (#119). Tipos disponibles: Webhook (firma con `whsec_…` mostrado una sola
  vez, resuelve DNS rechazando IPs privadas, 20 fallos = auto-deshabilita), Slack (Incoming Webhook, Block Kit, 
  URL `https://hooks.slack.com/services/…` solo, **Add to Slack** cuando credenciales están configuradas), 
  Google Chat (Incoming Webhook de espacio, Cards v2, URL `https://chat.googleapis.com/v1/spaces/…/messages?…` solo, 
  disponible solo con `GOOGLE_CHAT_ENABLED=true`). Los canales muestran badge de `integration_disabled` si su tipo 
  está apagado (Slack sin credenciales, Google Chat sin `GOOGLE_CHAT_ENABLED`).
- **Email externo:** Dominios permitidos y gestión de destinatarios externos (`pending` → `verified`
  → `unsubscribed` o `blocked`); template sin campos `sensitive` ni links.

**Comando `/gitops`** (requiere `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` / `SLACK_SIGNING_SECRET`):
cada organización instala el app guardando su fila en `slack_workspaces` (GitDB): **un workspace
puede instalarse en varias organizaciones** (una fila por workspace+organización), compartiendo bot token
(re-encriptado en todas). Endpoints `/api/slack/commands` y `/api/slack/interactions` verifican
firma (5 min window) y actúan como el usuario Slack vinculado. Flujos: (1) `/gitops login` → link
firmado para vincular cuenta (usuario debe ver ≥1 org del workspace); (2) `/gitops channel` →
modal nombre/idioma/organización (picker si hay varias permitidas); (3) `/gitops status` →
cuenta y canales por cada org visible. Rutas de Slack usan CSRF firmado.

Proyectos no tienen settings de notificación propios: muestran un "?" que dice dónde se gestionan,
y `/org/<org>/projects/<slug>/settings/alerts/settings` redirige a la organización (404 sin acceso).

Desarrollo con HTTPS para OAuth (Slack/Google Chat): `DEV_HTTPS=true` con certs en `.certs/`.
Para tunnels Cloudflare y otros hosts personalizados en desarrollo, listar en `DEV_ALLOWED_HOSTS`
(comma-separated, ej: `myapp.example.com`).

Al crear una organización (vía bootstrap o `/gitops-settings`), se llama automáticamente a
`roleService.createDefaultOrganizationRoles()`. Al crear un proyecto, se llama a
`roleService.createDefaultProjectRoles()`. Ambas operaciones inicializan sus roles por defecto.

- No guardar `.env`, credenciales Git, API keys ni secretos en el repositorio.
- Usar una `GITDB_ENCRYPTION_KEY` larga y aleatoria en produccion.
- Mantener scrypt para passwords, HMAC para sesiones y comparaciones timing-safe.
- No devolver secretos crudos por API.
- Cubrir con tests los cambios de permisos, persistencia y endpoints.

## Convenciones

Usar los patrones existentes (`*.domain.ts`, `*.service.ts`, `*.repository.ts`, `*.test.ts`),
inyeccion de dependencias y fakes en memoria. Los handlers API validan permisos primero y
normalizan errores. Ejecutar `bun run check`, `bun run lint`, `bun run test` y
`bun run format:check` antes de terminar cambios relevantes.

## Comportamiento conocido

**i18n imports from notifications:** `#lib/server/infra/notifications/index.ts` no re-exporta
los helpers i18n de email (`DEFAULT_MAIL_LOCALE`, `mailLocale`, `translator`…) porque cargan Paraglide
(requiere Vite), y el index de notifications lo importan módulos que corren fuera de Vite (como `$modules/auth`
en tests e2e). Importar estos helpers desde `#lib/server/infra/notifications/i18n`. Por la misma razón,
`e2e/fixtures/seed.ts` siembra dominios permitidos vía `NotificationSettingsRepository`, no desde `$modules/notifications`.

**Startup y readiness del servidor:** El auth guard en `hooks.server.ts` verifica readiness via
`getServerReadyState()` antes de procesar cualquier request. Durante startup, los navegadores
reciben una página de landing "GitOps is starting" que se recarga automáticamente, mientras que
API requests reciben 503 con header `retry-after: 3`. Si startup falla, ambos reciben 503
(página HTML para navegadores, JSON con "Server failed to start" para APIs). El endpoint `/health`
(usado por e2e e infraestructura) devuelve 200 solo tras completar startup. Aplica tanto en dev
(Vite carga en la primera request) como en producción. La bootstrap state es válida solo después
que startup termina.
