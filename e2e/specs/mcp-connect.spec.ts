// Sección "Agentes IA conectados" del perfil, modal de conexión y badge del menú de cuenta (#142).
// El proyecto admin tiene una clave MCP manual sembrada (e2e-mcp-project-admin) que no se revoca aquí:
// otros specs la usan. Las pruebas de revocar crean su propia clave.
import { test, expect, getSeed } from '../fixtures/auth';

const seed = getSeed();

const MCP_URL = 'https://mcp.e2e.test/mcp';

test.beforeEach(async ({ page, loginAs }) => {
  await loginAs('projectAdmin');
  await page.goto('/profile');
  await page.waitForLoadState('networkidle');
});

test('la sección lista la clave MCP manual y no la mezcla con las claves de API', async ({
  page,
}) => {
  const agents = page.getByRole('region', { name: 'Agentes IA conectados' });
  await expect(agents).toBeVisible();
  await expect(agents.getByText('e2e-mcp-project-admin')).toBeVisible();
  const apiKeys = page.getByRole('region', { name: 'Claves API' });
  await expect(apiKeys.getByText('e2e-mcp-project-admin')).toHaveCount(0);
  await expect(apiKeys.getByText('e2e-personal-project-admin')).toBeVisible();
});

test('el menú de cuenta muestra el badge MCP conectado y abre el modal', async ({ page }) => {
  await page.getByRole('button', { name: 'Cuenta' }).click();
  await expect(page.getByTestId('mcp-connected-badge')).toBeVisible();
  await page.getByRole('menuitem', { name: 'Conectar con IA' }).click();

  const dialog = page.getByRole('dialog', { name: 'Conecta tu agente de IA' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(MCP_URL)).toBeVisible();

  await dialog.getByRole('tab', { name: 'Claude Code / VS Code' }).click();
  await expect(
    dialog.getByText(`claude mcp add --transport http --scope user gitops ${MCP_URL}`),
  ).toBeVisible();
  await expect(dialog.getByRole('link', { name: /clave MCP manual/ })).toHaveAttribute(
    'href',
    '/profile#api-keys',
  );

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('el bloque "Conectar un agente" abre el modal y copiar muestra un toast', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByTestId('connect-agent').click();
  const dialog = page.getByRole('dialog', { name: 'Conecta tu agente de IA' });
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('copy-url').click();
  await expect(page.getByRole('status').filter({ hasText: 'URL copiada' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(MCP_URL);
});

test('revocar una conexión pide confirmación y la quita de la lista', async ({ page }) => {
  const name = `e2e-revocar-${Date.now()}`;
  await page.getByLabel('Nombre').fill(name);
  await page.getByLabel(/Para MCP/).check();
  await page.getByRole('button', { name: 'Crear clave API' }).click();

  const agents = page.getByRole('region', { name: 'Agentes IA conectados' });
  await expect(agents.getByText(name)).toBeVisible();

  await agents.getByRole('button', { name: `Revocar la conexión ${name}` }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Revocar conexión' });
  await expect(confirm).toBeVisible();

  // cancelar no revoca
  await confirm.getByRole('button', { name: 'Cancelar' }).click();
  await expect(confirm).toBeHidden();
  await expect(agents.getByText(name)).toBeVisible();

  await agents.getByRole('button', { name: `Revocar la conexión ${name}` }).click();
  await confirm.getByRole('button', { name: 'Revocar conexión' }).click();
  await expect(confirm).toBeHidden();
  await expect(agents.getByText(name)).toHaveCount(0);
});

test('la card del dashboard usa slugs reales, no ofrece conectar si ya hay conexión y se puede cerrar', async ({
  page,
}) => {
  await page.goto(`/org/${seed.primaryOrgSlug}/projects/${seed.primaryProjectSlug}/overview`);
  const card = page.getByTestId('ask-agent-card');
  await expect(card).toBeVisible();
  await expect(card.getByRole('heading', { name: 'Prueba a preguntar…' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Conectar Claude' })).toHaveCount(0);
  await expect(card).toContainText(`${seed.primaryOrgSlug}/${seed.primaryProjectSlug}`);

  await card.getByRole('button', { name: 'Cerrar sugerencias del agente' }).click();
  await expect(card).toBeHidden();
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('ask-agent-card')).toHaveCount(0);
});

test('el atajo del servicio copia la pregunta con el slug real org/proyecto/servicio', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(
    `/org/${seed.primaryOrgSlug}/projects/${seed.primaryProjectSlug}/code-report/services/${seed.seededServiceSlug}`,
  );
  await page.waitForLoadState('networkidle');
  const slug = `${seed.primaryOrgSlug}/${seed.primaryProjectSlug}/${seed.seededServiceSlug}`;
  await page.getByTestId('ask-agent-button').click();
  const menu = page.getByRole('menu', { name: 'Pregúntale a tu agente' });
  await expect(menu).toContainText(`\`${slug}\``);
  // ya hay una conexión activa: no se ofrece conectar
  await expect(menu.getByRole('menuitem', { name: 'Conectar Claude' })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'Copiar pregunta' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Pregunta copiada' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`\`${slug}\``);
});
