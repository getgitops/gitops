import { test, expect, getSeed } from '../fixtures/auth';
import { E2E_BASE_URL } from '../global-setup';
import { E2E_FEED_CVE_ID } from '../fixtures/seed';

// the feed stays disabled in the suite: with permission the endpoints answer empty with
// `feedEnabled: false`, without it the organization looks like it has no feed (404)
const seed = getSeed();
const base = `${E2E_BASE_URL}/api/cves`;
const query = `organizationId=${seed.primaryOrgId}`;

test.describe('/api/cves', () => {
  test('a caller with organization:cves:feed:read gets the feed answers', async ({
    page,
    loginAs,
  }) => {
    await loginAs('orgCveFeedReader');
    const watchlist = await page.request.get(`${base}/watchlist?${query}`);
    expect(watchlist.status()).toBe(200);
    await expect(watchlist.json()).resolves.toMatchObject({
      feedEnabled: false,
      // cve-feed.spec.ts may have followed technologies before this spec runs
      technologies: expect.any(Array),
    });

    const feed = await page.request.get(`${base}/feed?${query}`);
    expect(feed.status()).toBe(200);
    await expect(feed.json()).resolves.toEqual({
      feedEnabled: false,
      items: [],
      nextCursor: null,
      total: 0,
    });

    const detail = await page.request.get(`${base}/${E2E_FEED_CVE_ID}?${query}`);
    expect(detail.status()).toBe(200);
    await expect(detail.json()).resolves.toEqual({ feedEnabled: false, cve: null });
  });

  test('affectsMe needs organization:projects:read', async ({ page, loginAs }) => {
    await loginAs('orgCveFeedReader');
    expect((await page.request.get(`${base}/feed?${query}&affectsMe=true`)).status()).toBe(403);
    await loginAs('orgAdmin');
    expect((await page.request.get(`${base}/feed?${query}&affectsMe=true`)).status()).toBe(200);
  });

  test('invalid parameters are a 400', async ({ page, loginAs }) => {
    await loginAs('orgCveFeedReader');
    const response = await page.request.get(`${base}/feed?${query}&severity=nope`);
    expect(response.status()).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: 'invalid_request' });
  });

  test('without the permission the organization is a 404', async ({ page, loginAs }) => {
    await loginAs('orgNone');
    for (const path of ['watchlist', 'feed', E2E_FEED_CVE_ID]) {
      expect((await page.request.get(`${base}/${path}?${query}`)).status()).toBe(404);
    }
  });

  test('an anonymous caller is rejected', async ({ request }) => {
    const response = await request.get(`${base}/feed?${query}`, { maxRedirects: 0 });
    expect([401, 404]).toContain(response.status());
  });
});
