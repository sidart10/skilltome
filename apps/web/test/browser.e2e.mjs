import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { preview } from 'astro';
import { chromium } from 'playwright';

const routes = ['/', '/kits', '/setup', '/trust', '/submit'];
const viewports = [
  { width: 1280, height: 800 },
  { width: 679, height: 844 },
  { width: 390, height: 844 },
  { width: 360, height: 800 },
];

async function checkDropdown(page, name) {
  const more = name === 'More apps';
  const trigger = page.getByRole('button', { name });
  await trigger.evaluate(button => button.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await trigger.click();
  const menu = page.locator(more ? '.fm-hero-apps-wrap .fm-more-apps-menu' : '.fm-glass-filter-row .fm-dd-menu');
  await menu.waitFor({ state: 'visible' });
  const result = await menu.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const visible = [];
    const obscured = [];
    const items = element.querySelectorAll('.fm-dd-item, .fm-more-apps-item');
    items.forEach((item, index) => {
      const rect = item.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      if (y < Math.max(0, bounds.top) || y >= Math.min(innerHeight, bounds.bottom)) return;
      visible.push(index);
      const hit = document.elementFromPoint(x, y);
      if (!element.contains(hit)) obscured.push([item.textContent, hit?.className]);
    });
    const counts = [...element.querySelectorAll('.fm-dd-count')];
    const range = document.createRange();
    const wrapped = counts.filter(count => {
      range.selectNodeContents(count);
      const style = getComputedStyle(count);
      return range.getClientRects().length !== 1 || count.getBoundingClientRect().height >= 24 ||
        style.whiteSpace !== 'nowrap' || style.flexShrink !== '0';
    });
    return {
      left: bounds.left, right: bounds.right, width: innerWidth, visible, obscured,
      counts: counts.length, wrapped: wrapped.map(count => count.textContent),
    };
  });
  assert.ok(result.left >= 0 && result.right <= result.width, name + ' ' + JSON.stringify(result));
  assert.deepEqual(result.visible.slice(0, 3), more ? [0, 1] : [0, 1, 2], name);
  assert.deepEqual(result.obscured, [], name);
  if (name.startsWith('Creators') || name.startsWith('Categories')) {
    assert.ok(result.counts > 0, name);
    assert.deepEqual(result.wrapped, [], name);
  }
  await trigger.click();
  await menu.waitFor({ state: 'hidden' });
}

async function checkScrollFades(page, width) {
  const capsule = page.locator('.fm-hero-apps-wrap .fm-apps');
  assert.ok(await capsule.evaluate(el => {
    const style = getComputedStyle(el);
    return style.maskImage === 'none' && parseFloat(style.borderRightWidth) > 0;
  }), 'App capsule must keep its unmasked border');

  for (const selector of ['.fm-apps-track', '.fm-type-tabs']) {
    const strip = page.locator(selector);
    await strip.waitFor({ state: 'visible' });
    const overflow = await strip.evaluate(el => el.scrollWidth - el.clientWidth > 2);
    assert.equal(overflow, width < 679, selector);
    if (overflow) {
      await page.locator(selector + '[data-scroll-right="true"]').waitFor();
      assert.notEqual(await strip.evaluate(el => getComputedStyle(el).maskImage), 'none', selector);
      await strip.evaluate(el => { el.scrollLeft = el.scrollWidth; });
      await page.locator(selector + '[data-scroll-right]').waitFor({ state: 'detached' });
    }
    assert.equal(await strip.getAttribute('data-scroll-right'), null, selector);
    assert.equal(await strip.evaluate(el => getComputedStyle(el).maskImage), 'none', selector);
  }
}

async function checkStorefront(browser, baseURL, viewport, colorScheme) {
  const mobile = viewport.width < 760;
  const page = await browser.newPage({ baseURL, viewport, colorScheme, isMobile: mobile, hasTouch: mobile });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push([page.url(), error.message]));
  page.on('console', message => {
    if (message.type() === 'error') errors.push([page.url(), message.location().url, message.text()]);
  });
  try {
    // Keep preview independent of production CORS, telemetry and the font CDN.
    const worker = 'https://mcp.skilltome.xyz';
    await page.route('https://fonts.googleapis.com/**', route =>
      route.fulfill({ contentType: 'text/css', body: '' })
    );
    await page.route(worker + '/health', route => route.fulfill({ json: { ok: true } }));
    await page.route(worker + '/api/v1/telemetry/trending*', route => route.fulfill({ json: { items: [] } }));
    await page.route(worker + '/api/v1/me', route =>
      route.fulfill({ json: { authenticated: false, user: null } })
    );
    await page.addInitScript(theme => localStorage.setItem('skilltome-theme', theme), colorScheme);
    for (const route of routes) {
      const response = await page.goto(route);
      assert.ok(response.ok(), route);
      await page.locator('astro-island[ssr][client="load"]').first().waitFor({ state: 'detached' });
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('html').getAttribute('data-theme'), colorScheme, route);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route);
      if (route === '/') {
        if (mobile) await checkScrollFades(page, viewport.width);
        for (const name of ['Sort: Curated', 'Creators: All Creators', 'Categories: All Categories', 'More apps']) {
          await checkDropdown(page, name);
        }
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

test('storefront in Chromium', async t => {
  assert.ok(existsSync('dist/index.html'), 'Run npm run build -w @skilltome/web first');
  const host = '127.0.0.1';
  const server = await preview({ server: { host, port: 0 } });
  let browser;
  try {
    const baseURL = `http://${host}:${server.server.address().port}`;
    browser = await chromium.launch();
    for (const viewport of viewports) {
      for (const colorScheme of ['light', 'dark']) {
        await t.test(`${viewport.width}×${viewport.height} ${colorScheme}`, async () => {
          await checkStorefront(browser, baseURL, viewport, colorScheme);
        });
      }
    }
  } finally {
    await Promise.all([browser?.close(), server.stop()]);
  }
});
