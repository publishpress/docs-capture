import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchOptions } from '../lib/browser.mjs';

test('the channel comes from DOCS_CAPTURE_BROWSER_CHANNEL', () => {
    assert.deepEqual(launchOptions({ DOCS_CAPTURE_BROWSER_CHANNEL: 'chrome' }), { channel: 'chrome' });
});

test('without it, Playwright\'s own Chromium is used', () => {
    assert.deepEqual(launchOptions({}), {});
    assert.deepEqual(launchOptions({ DOCS_CAPTURE_BROWSER_CHANNEL: '' }), {});
});

test('the admin bar is hidden outside wp-admin and kept inside it', async () => {
    const { chromium } = await import('@playwright/test');
    const { HIDE_FRONT_ADMIN_BAR_JS } = await import('../lib/browser.mjs');
    const { createServer } = await import('node:http');
    // What WordPress prints for a logged-in user: the bar, and a 32px top margin on <html>.
    const html = '<style>html{margin-top:32px!important}</style><div id="wpadminbar" style="height:32px">bar</div><p id="top">page</p>';
    const server = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html));
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch();
    try {
        const context = await browser.newContext();
        await context.addInitScript(HIDE_FRONT_ADMIN_BAR_JS);
        const page = await context.newPage();
        const state = () => page.evaluate(() => ({
            bar: getComputedStyle(document.getElementById('wpadminbar')).display !== 'none',
            margin: getComputedStyle(document.documentElement).marginTop,
        }));

        await page.goto(`${base}/?page_id=11`);
        assert.deepEqual(await state(), { bar: false, margin: '0px' });

        await page.goto(`${base}/wp-admin/admin.php?page=x`);
        assert.deepEqual(await state(), { bar: true, margin: '32px' });

        // A `goto` action back to the front end hides it again.
        await page.goto(`${base}/sample-page/`);
        assert.deepEqual(await state(), { bar: false, margin: '0px' });
    } finally {
        await browser.close();
        server.close();
    }
});
