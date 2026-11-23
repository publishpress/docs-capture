import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { mapWithOpened, MAX_OPENS, MAX_SWITCHES } from '../lib/open-closed.mjs';

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser.close(); });

async function fixturePage(content) {
    const page = await browser.newPage();
    await page.setContent(content);
    return page;
}

test('closed details are opened and their controls carry opened_by', async () => {
    const page = await fixturePage('<details><summary>More</summary><input aria-label="Hidden field"></details>');
    const entries = await mapWithOpened(page);
    const field = entries.find((e) => e.label === 'Hidden field');
    assert.ok(field, 'Hidden field missing');
    assert.equal(await page.locator(field.opened_by).count(), 1);
    assert.equal(await page.locator(field.opened_by).evaluate((el) => el.tagName), 'SUMMARY');
    await page.close();
});

test('each unselected tab is clicked in turn', async () => {
    const page = await fixturePage(`
        <button role="tab" id="t1" aria-selected="true">First</button>
        <button role="tab" id="t2" aria-selected="false">Second</button>
        <div id="p1"><input aria-label="First field"></div>
        <div id="p2" hidden><input aria-label="Second field"></div>
        <script>
            const tabs = [...document.querySelectorAll('[role=tab]')];
            tabs.forEach((tab, i) => tab.addEventListener('click', () => {
                tabs.forEach((t, j) => t.setAttribute('aria-selected', String(i === j)));
                document.getElementById('p1').hidden = i !== 0;
                document.getElementById('p2').hidden = i !== 1;
            }));
        </script>`);
    const entries = await mapWithOpened(page);
    const second = entries.find((e) => e.label === 'Second field');
    assert.ok(second, 'Second field missing');
    assert.equal(second.opened_by, '#t2');
    assert.equal(second.tab, 'Second');
    await page.close();
});

test('aria-expanded=false buttons and closed postboxes are opened', async () => {
    const page = await fixturePage(`
        <style>.closed .inside { display: none; }</style>
        <button aria-expanded="false" aria-controls="p" id="toggle">Advanced</button>
        <div id="p" hidden><input aria-label="Toggled field"></div>
        <div class="postbox closed"><button class="handlediv"></button><div class="inside"><input aria-label="Box field"></div></div>
        <script>
            document.getElementById('toggle').addEventListener('click', () => {
                document.getElementById('p').hidden = false;
                document.getElementById('toggle').setAttribute('aria-expanded', 'true');
            });
            document.querySelector('.handlediv').addEventListener('click', () => {
                document.querySelector('.postbox').classList.remove('closed');
            });
        </script>`);
    const labels = (await mapWithOpened(page)).map((e) => e.label);
    assert.ok(labels.includes('Toggled field'), labels.join());
    assert.ok(labels.includes('Box field'), labels.join());
    await page.close();
});

test('links that leave the page are never clicked', async () => {
    const page = await fixturePage(`
        <a href="https://elsewhere.test/x" aria-expanded="false" onclick="window.clicked = true; return false;">Menu</a>
        <button type="submit" aria-expanded="false" onclick="window.clicked = true">Save</button>`);
    const before = page.url();
    await mapWithOpened(page);
    assert.equal(page.url(), before);
    assert.equal(await page.evaluate(() => window.clicked), undefined);
    await page.close();
});

test('entries visible on load have no opened_by', async () => {
    const page = await fixturePage('<input aria-label="Plain"><details><summary>More</summary><input aria-label="Inner"></details>');
    const entries = await mapWithOpened(page);
    assert.equal(entries.find((e) => e.label === 'Plain').opened_by, undefined);
    assert.ok(entries.find((e) => e.label === 'Inner').opened_by);
    await page.close();
});

test('stops after MAX_OPENS clicks', async () => {
    const items = Array.from({ length: 50 }, (_, i) => `<details><summary>S${i}</summary><input aria-label="F${i}"></details>`).join('');
    const page = await fixturePage(items);
    const entries = await mapWithOpened(page);
    const opened = entries.filter((e) => e.opened_by);
    assert.ok(opened.length > 0);
    assert.ok(opened.length <= MAX_OPENS, `${opened.length}`);
    assert.equal(MAX_OPENS, 40);
    await page.close();
});

test('hash-only tabs are clicked in turn and the loop carries on', async () => {
    const page = await fixturePage(`
        <a role="tab" id="h1" href="#p1" aria-selected="true">One</a>
        <a role="tab" id="h2" href="#p2" aria-selected="false">Two</a>
        <a role="tab" id="h3" href="#p3" aria-selected="false">Three</a>
        <div id="p1"><input aria-label="One field"></div>
        <div id="p2" hidden><input aria-label="Two field"></div>
        <div id="p3" hidden><input aria-label="Three field"></div>
        <script>
            const tabs = [...document.querySelectorAll('[role=tab]')];
            tabs.forEach((tab, i) => tab.addEventListener('click', () => {
                tabs.forEach((t, j) => t.setAttribute('aria-selected', String(i === j)));
                [1, 2, 3].forEach((n) => { document.getElementById('p' + n).hidden = n !== i + 1; });
            }));
        </script>`);
    const entries = await mapWithOpened(page);
    assert.equal(entries.find((e) => e.label === 'Two field')?.opened_by, '#h2');
    assert.equal(entries.find((e) => e.label === 'Three field')?.opened_by, '#h3');
    await page.close();
});

test('Screen Options and Help are never opened', async () => {
    const page = await fixturePage(`
        <div id="screen-meta">
            <div id="screen-options-wrap" hidden><input type="checkbox" aria-label="Show column"></div>
            <div id="contextual-help-wrap" hidden><button role="tab" aria-selected="false" id="help-tab">Overview</button></div>
        </div>
        <div id="screen-meta-links">
            <button id="show-settings-link" aria-expanded="false" aria-controls="screen-options-wrap">Screen Options</button>
            <button id="contextual-help-link" aria-expanded="false" aria-controls="contextual-help-wrap">Help</button>
        </div>
        <details><summary>More</summary><input aria-label="Plugin field"></details>
        <script>
            window.clicked = [];
            document.querySelectorAll('#screen-meta button, #screen-meta-links button').forEach((b) =>
                b.addEventListener('click', () => window.clicked.push(b.id)));
        </script>`);
    const entries = await mapWithOpened(page);
    assert.deepEqual(await page.evaluate(() => window.clicked), []);
    assert.ok(entries.find((e) => e.label === 'Plugin field')?.opened_by);
    await page.close();
});

const REVEAL = `
    <script>
        document.querySelectorAll('[data-reveals]').forEach((box) => box.addEventListener('change', () => {
            document.getElementById(box.dataset.reveals).hidden = !box.checked;
        }));
    </script>`;

test('a switch that is off is turned on, what it reveals is tagged with it, and it is turned off again', async () => {
    const page = await fixturePage(`
        <label><input type="checkbox" id="admin" data-reveals="admin-fields"> Admin Notification</label>
        <div id="admin-fields" hidden><input aria-label="Admin Subject"><textarea aria-label="Admin Message"></textarea></div>
        <label><input type="checkbox" id="user" data-reveals="user-fields"> User Notification</label>
        <div id="user-fields" hidden><input aria-label="User Subject"></div>${REVEAL}`);
    const entries = await mapWithOpened(page);
    const by = (label) => entries.find((e) => e.label === label);
    assert.equal(by('Admin Subject')?.opened_by, '#admin');
    assert.equal(by('Admin Message')?.opened_by, '#admin');
    assert.equal(by('User Subject')?.opened_by, '#user');
    assert.equal(by('Admin Notification').opened_by, undefined);
    assert.deepEqual(await page.evaluate(() => [admin.checked, user.checked]), [false, false]);
    await page.close();
});

test('a styled switch with a hidden input is listed and turned on by its label', async () => {
    const page = await fixturePage(`
        <style>.toggle input { display: none; } .toggle span { display: inline-block; width: 30px; height: 16px; }</style>
        <label for="notify">Admin Notification</label>
        <label class="toggle"><input type="checkbox" id="notify" data-reveals="fields"><span></span></label>
        <div id="fields" hidden><input aria-label="Users to Email"></div>${REVEAL}`);
    const entries = await mapWithOpened(page);
    const toggle = entries.find((e) => e.label === 'Admin Notification');
    assert.equal(toggle?.selector, 'label[for="notify"]');
    assert.equal(toggle.role, 'checkbox');
    assert.equal(entries.find((e) => e.label === 'Users to Email')?.opened_by, 'label[for="notify"]');
    assert.equal(await page.evaluate(() => notify.checked), false);
    await page.close();
});

test('switches that are on, disabled or select list table rows are left alone', async () => {
    const page = await fixturePage(`
        <input type="checkbox" id="on" checked aria-label="On">
        <input type="checkbox" id="off" disabled aria-label="Disabled">
        <table class="wp-list-table"><tr><th class="check-column"><input type="checkbox" id="row" aria-label="Select row"></th></tr></table>
        <script>
            window.changed = [];
            document.querySelectorAll('input').forEach((b) => b.addEventListener('change', () => window.changed.push(b.id)));
        </script>`);
    await mapWithOpened(page);
    assert.deepEqual(await page.evaluate(() => window.changed), []);
    await page.close();
});

test('a page with nothing hidden maps the same as before', async () => {
    const page = await fixturePage('<label><input type="checkbox" name="a"> Plain box</label><input aria-label="Text">');
    const entries = await mapWithOpened(page);
    assert.deepEqual(entries.map((e) => [e.label, e.opened_by]), [['Plain box', undefined], ['Text', undefined]]);
    assert.equal(await page.evaluate(() => document.querySelector('[name=a]').checked), false);
    await page.close();
});

test('stops after MAX_SWITCHES switches', async () => {
    const boxes = Array.from({ length: 50 }, (_, i) => `<input type="checkbox" id="b${i}" aria-label="B${i}">`).join('');
    const page = await fixturePage(`${boxes}<script>window.n = 0; document.querySelectorAll('input').forEach((b) =>
        b.addEventListener('change', () => { if (b.checked) window.n += 1; }));</script>`);
    await mapWithOpened(page);
    assert.equal(await page.evaluate(() => window.n), MAX_SWITCHES);
    await page.close();
});

test('WordPress nav tabs that stay on the page are clicked', async () => {
    const page = await fixturePage(`
        <h2 class="nav-tab-wrapper"><a class="nav-tab nav-tab-active" href="#one">One</a><a class="nav-tab" id="two-tab" href="#two">Two</a>
        <a class="nav-tab" href="https://elsewhere.test/?tab=three" onclick="window.left = true; return false;">Three</a></h2>
        <div id="one"><input aria-label="One field"></div><div id="two" hidden><input aria-label="Two field"></div>
        <script>document.getElementById('two-tab').addEventListener('click', () => { one.hidden = true; two.hidden = false; });</script>`);
    const entries = await mapWithOpened(page);
    assert.equal(entries.find((e) => e.label === 'Two field')?.opened_by, '#two-tab');
    assert.equal(await page.evaluate(() => window.left), undefined);
    await page.close();
});

test('a plain list of "#" tab links is clicked in turn, and its fields name their tab', async () => {
    const page = await fixturePage(`
        <div class="slide">
            <ul class="tabs">
                <li class="selected"><a href="#" data-tab_id="tab-0">Caption</a></li>
                <li><a href="#" data-tab_id="tab-1">Product Filters</a></li>
                <li><a href="#" data-tab_id="tab-2">Display Settings</a></li>
            </ul>
            <div class="tab tab-0"><textarea aria-label="Caption text"></textarea></div>
            <div class="tab tab-1" hidden><select aria-label="Price Type"><option>Any</option></select></div>
            <div class="tab tab-2" hidden><input type="number" aria-label="Product Limit"></div>
        </div>
        <script>
            document.querySelectorAll('.tabs a').forEach((a) => a.addEventListener('click', (e) => {
                e.preventDefault();
                document.querySelectorAll('.tabs li').forEach((li) => li.classList.toggle('selected', li === a.parentElement));
                document.querySelectorAll('.tab').forEach((t) => { t.hidden = !t.classList.contains(a.dataset.tab_id); });
            }));
        </script>`);
    const entries = await mapWithOpened(page);
    const price = entries.find((e) => e.label === 'Price Type');
    const limit = entries.find((e) => e.label === 'Product Limit');
    assert.ok(price?.opened_by, 'Price Type missing');
    assert.equal(await page.locator(price.opened_by).textContent(), 'Product Filters');
    assert.equal(price.tab, 'Product Filters');
    assert.equal(await page.locator(limit.opened_by).textContent(), 'Display Settings');
    assert.equal(limit.tab, 'Display Settings');
    assert.equal(entries.find((e) => e.label === 'Caption text').tab, 'Caption');
    await page.close();
});
