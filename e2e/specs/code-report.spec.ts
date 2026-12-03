import { test, expect } from '../fixtures/auth';
import { expectAllowed, expectDenied } from '../fixtures/expect-access';
import { getSeed } from '../fixtures/auth';

const seed = getSeed();
const base = `/org/${seed.primaryOrgSlug}/projects/${seed.primaryProjectSlug}/code-report`;

const readOnlyRoutes = [
  `${base}/dashboard`,
  `${base}/history`,
  `${base}/security-policy`,
  `${base}/services`,
  `${base}/services/${seed.seededServiceSlug}`,
  `${base}/settings`,
];

test.describe('code report — no codereport:*:read grant at all', () => {
  test('a project:project:read-only role is denied every sub-page', async ({
    page,
    loginAs,
  }) => {
    await loginAs('projectReadOnly');
    for (const route of readOnlyRoutes) {
      await expectDenied(page, route);
    }
  });
});

test.describe('code report — project viewer (read, no create/update)', () => {
  test('sees every sub-page', async ({ page, loginAs }) => {
    await loginAs('projectViewer');
    for (const route of readOnlyRoutes) {
      await expectAllowed(page, route);
    }
  });

  test('the "add service" button is hidden on the services list', async ({ page, loginAs }) => {
    await loginAs('projectViewer');
    await page.goto(`${base}/services`);
    await expect(page.getByRole('button', { name: 'Añadir servicio' })).toHaveCount(0);
  });

  test('the delete button is hidden on the service detail page', async ({ page, loginAs }) => {
    await loginAs('projectViewer');
    await page.goto(`${base}/services/${seed.seededServiceSlug}`);
    await expect(page.getByRole('button', { name: 'Borrar servicio' })).toHaveCount(0);
  });
});

test.describe('code report — project developer (has create, not delete)', () => {
  test('the "add service" button is visible on the services list', async ({ page, loginAs }) => {
    await loginAs('projectDeveloper');
    await page.goto(`${base}/services`);
    await expect(page.getByRole('button', { name: 'Añadir servicio' })).toBeVisible();
  });

  // PROJECT_DEVELOPER_PERMISSIONS grants codereport:reports:create/update but not :delete —
  // developer stays read+create/update, only admin gets delete.
  test('the delete button is still hidden on the service detail page', async ({
    page,
    loginAs,
  }) => {
    await loginAs('projectDeveloper');
    await page.goto(`${base}/services/${seed.seededServiceSlug}`);
    await expect(page.getByRole('button', { name: 'Borrar servicio' })).toHaveCount(0);
  });
});

test.describe('code report — project admin (has delete)', () => {
  test('the delete button is visible on the service detail page', async ({ page, loginAs }) => {
    await loginAs('projectAdmin');
    await page.goto(`${base}/services/${seed.seededServiceSlug}`);
    await expect(page.getByRole('button', { name: 'Borrar servicio' })).toBeVisible();
  });
});

test.describe('code report — services create, real mutation', () => {
  test('project developer can create a service via POST', async ({ page, loginAs }) => {
    await loginAs('projectDeveloper');
    const response = await page.request.post(`${base}/services?/create`, {
      form: { name: 'E2E Mutation Service', slug: 'e2e-mutation-service', tags: '' },
    });
    const body = await response.json();
    expect(body.type).not.toBe('failure');

    await page.goto(`${base}/services`);
    await expect(page.getByText('E2E Mutation Service')).toBeVisible();
  });

  test('project viewer gets a 403 on the same POST', async ({ page, loginAs }) => {
    await loginAs('projectViewer');
    const response = await page.request.post(`${base}/services?/create`, {
      form: { name: 'Should Not Be Created', slug: 'should-not-be-created-service', tags: '' },
    });
    const body = await response.json();
    expect(body.type).toBe('failure');
    expect(body.status).toBe(403);
  });
});

test.describe('code report — service without a repository (created by the CLI)', () => {
  const settings = `${base}/services/${seed.seededServiceSlug}?tab=settings`;

  test('project admin sees the "Repositorio" section in the settings tab', async ({
    page,
    loginAs,
  }) => {
    await loginAs('projectAdmin');
    await page.goto(settings);
    const section = page.getByTestId('link-repository');
    await expect(section).toBeVisible();
    await expect(section.getByRole('heading', { name: 'Repositorio' })).toBeVisible();
    // the throwaway organization has no GitHub connection
    await expect(page.getByTestId('link-no-connections')).toBeVisible();
  });

  test('project viewer sees it read-only, without the link action', async ({ page, loginAs }) => {
    await loginAs('projectViewer');
    await page.goto(settings);
    await expect(page.getByTestId('link-forbidden')).toBeVisible();
    await expect(page.getByTestId('link-details')).toHaveCount(0);
  });

  test('project developer cannot link a repository (no repositories:create)', async ({
    page,
    loginAs,
  }) => {
    await loginAs('projectDeveloper');
    const response = await page.request.post(`${base}/services/${seed.seededServiceSlug}?/linkRepository`, {
      form: { repositoryId: 'whatever' },
    });
    const body = await response.json();
    expect(body.type).toBe('failure');
    expect(body.status).toBe(403);
  });

  test('project admin gets a clean error for a repository that does not exist', async ({
    page,
    loginAs,
  }) => {
    await loginAs('projectAdmin');
    const response = await page.request.post(`${base}/services/${seed.seededServiceSlug}?/linkRepository`, {
      form: { repositoryId: 'does-not-exist' },
    });
    const body = await response.json();
    expect(body.type).toBe('failure');
    expect(body.status).toBe(400);
  });
});

test.describe('code report — deleting a service, real mutation', () => {
  // regression: deleting used to fail with "Project not found"
  test('project admin deletes a service and goes back to the list', async ({ page, loginAs }) => {
    await loginAs('projectAdmin');
    // unique per run: a retry must not collide with the service a previous attempt created
    const slug = `e2e-delete-${Date.now()}`;
    const create = await page.request.post(`${base}/services?/create`, {
      form: { name: `E2E Delete ${slug}`, slug, tags: '' },
    });
    expect((await create.json()).type).not.toBe('failure');

    await page.goto(`${base}/services/${slug}`);
    const dialog = page.getByRole('alertdialog');
    // the click does nothing until the page is hydrated: repeat it until the dialog opens
    await expect(async () => {
      await page.getByRole('button', { name: 'Borrar servicio', exact: true }).click();
      await expect(dialog).toBeVisible({ timeout: 1000 });
    }).toPass();
    const confirm = dialog.getByRole('button', { name: 'Borrar servicio y análisis' });
    await expect(confirm).toBeDisabled();
    // the confirmation asks for the slug
    await dialog.getByRole('textbox').fill(slug);
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect(page).toHaveURL(`${base}/services`);
    await expect(page.getByText('Project not found')).toHaveCount(0);
    await expect(page.getByText(slug)).toHaveCount(0);
  });
});
});
