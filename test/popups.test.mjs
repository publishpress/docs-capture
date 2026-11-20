import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { closePopups } from '../lib/popups.mjs';

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser.close(); });

async function fixturePage(content) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.setContent(`<style>body{margin:0} .overlay{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99}
        .box{background:#fff;width:400px;margin:100px auto;padding:20px}</style>
        <h1>Settings</h1><input aria-label="Field">${content}`);
    return page;
}

const gone = (page, selector) => page.locator(selector).isVisible().then((v) => !v);

test('a sign-up backdrop is closed with its close button', async () => {
    const page = await fixturePage(`<div class="overlay msd-optin-overlay"><div class="box">Join our list
        <button>Subscribe</button><button class="msd-optin-close" aria-label="Close">×</button></div></div>
        <script>document.querySelector('.msd-optin-close').onclick = () => document.querySelector('.overlay').remove();
        document.querySelector('.box button').onclick = () => { window.subscribed = true; };</script>`);
    assert.equal(await closePopups(page), 1);
    assert.ok(await gone(page, '.overlay'));
    assert.equal(await page.evaluate(() => window.subscribed), undefined);
    await page.close();
});

test('"No thanks" and Skip count as close buttons', async () => {
    for (const label of ['No thanks', 'Skip']) {
        const page = await fixturePage(`<div class="overlay"><div class="box"><a href="#" id="b">${label}</a></div></div>
            <script>b.onclick = (e) => { e.preventDefault(); document.querySelector('.overlay').remove(); };</script>`);
        assert.equal(await closePopups(page), 1, label);
        await page.close();
    }
});

test('a modal dialog with no button is closed with Escape', async () => {
    const page = await fixturePage(`<div role="dialog" aria-modal="true" class="box" style="position:fixed;top:0;left:0">Welcome!</div>
        <script>document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.querySelector('[role=dialog]').remove(); });</script>`);
    assert.equal(await closePopups(page), 1);
    await page.close();
});

test('a popup that will not close fails with its selector', async () => {
    const page = await fixturePage('<div class="overlay" id="stuck"><div class="box">Locked</div></div>');
    await assert.rejects(closePopups(page), /^Error: A popup covers the page: #stuck$/);
    await page.close();
});

test('a page with no popup is left alone', async () => {
    const page = await fixturePage(`<div style="position:fixed;bottom:0;right:0;width:200px;height:50px;background:rgba(0,0,0,.5)">Toast</div>
        <div style="position:fixed;inset:0;background:transparent;pointer-events:none"></div>
        <div style="position:absolute;top:0;left:0;width:100%;height:100%;background:#fff;z-index:-1"></div>`);
    assert.equal(await closePopups(page), 0);
    await page.close();
});

test("WordPress's media modal is left open", async () => {
    const page = await fixturePage(`<div class="media-modal wp-core-ui" role="dialog" aria-modal="true" style="position:fixed;inset:30px;background:#fff">
        <button class="media-modal-close">Close</button></div><div class="media-modal-backdrop overlay"></div>`);
    assert.equal(await closePopups(page), 0);
    assert.ok(await page.locator('.media-modal').isVisible());
    await page.close();
});
