import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { extractControls } from '../lib/ui-map.mjs';
import { mapPages, exitCodeFor } from '../bin/ui-map.mjs';

const html = readFileSync(new URL('./fixtures/controls.html', import.meta.url), 'utf8');

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser.close(); });

async function fixturePage(content = html) {
    const page = await browser.newPage();
    await page.setContent(content);
    return page;
}

test('every visible control gets an entry and hidden ones do not', async () => {
    const page = await fixturePage();
    const entries = await extractControls(page);
    const labels = entries.map((e) => e.label);
    for (const wanted of ['Filter', 'Aria name', 'Role button', 'Role switch', 'Plain tab', 'First link', 'Panel field']) {
        assert.ok(labels.includes(wanted), `missing ${wanted}: ${labels}`);
    }
    for (const unwanted of ['Gone', 'Invisible', 'Nested hidden']) {
        assert.ok(!labels.includes(unwanted), `unexpected ${unwanted}`);
    }
    assert.ok(!entries.some((e) => e.name === 'hid'));
    assert.ok(entries.some((e) => e.role === 'select'));
    assert.ok(entries.some((e) => e.name === 'notes'));
    await page.close();
});

test('WordPress chrome is left out, page content stays', async () => {
    const page = await fixturePage();
    const labels = (await extractControls(page)).map((e) => e.label);
    assert.ok(!labels.includes('Menu link'));
    assert.ok(!labels.includes('Bar button'));
    assert.ok(labels.includes('Body button'));
    await page.close();
});

test('exit code is non-zero only when no page mapped', () => {
    assert.equal(exitCodeFor({ pages: [{ ok: false }, { ok: false }] }), 1);
    assert.equal(exitCodeFor({ pages: [{ ok: false }, { ok: true }] }), 0);
    assert.equal(exitCodeFor({ pages: [] }), 1);
    assert.equal(exitCodeFor({ pages: [{ ok: false, partial: true }] }), 0);
});

test('labels resolve from label[for], wrapping label, aria-label, aria-labelledby, then text', async () => {
    const page = await fixturePage();
    const entries = await extractControls(page);
    const by = (name) => entries.find((e) => e.name === name);
    assert.deepEqual(
        { label: entries.find((e) => e.id === 'ml_gallery_filter').label, selector: entries.find((e) => e.id === 'ml_gallery_filter').selector },
        { label: 'Filter', selector: '#ml_gallery_filter' },
    );
    assert.equal(by('wrapped').label, 'Wrapped label');
    assert.equal(by('aria').label, 'Aria name');
    assert.equal(by('by').label, 'Labelled by span');
    assert.equal(entries.find((e) => e.selector === 'button.solo-button').label, 'Save changes');
    await page.close();
});

test('a control with no label of its own takes its table row heading', async () => {
    const page = await fixturePage(`<table>
<tr><td class="tipsy-tooltip" title="Help">Width</td><td><input type="number" name="settings[width]"> px</td></tr>
<tr><th scope="row">Slides to Show per Device</th><td><input type="number" name="settings[items_phone]"><input type="number" name="settings[items_desktop]"></td></tr>
<tr><td>Height</td><td><input type="number" name="settings[height]" aria-label="Own height"></td></tr>
<tr><td><input type="checkbox" name="settings[first]"></td><td>Not a heading</td></tr>
<tr><td><button>Busy heading</button> Text</td><td><input name="settings[busy]"></td></tr>
</table>`);
    const entries = await extractControls(page);
    const by = (name) => entries.find((e) => e.name === name).label;
    assert.equal(by('settings[width]'), 'Width');
    assert.equal(by('settings[items_phone]'), 'Slides to Show per Device');
    assert.equal(by('settings[items_desktop]'), 'Slides to Show per Device');
    assert.equal(by('settings[height]'), 'Own height', 'its own label wins');
    assert.equal(by('settings[first]'), '', 'a control in the first cell has no row heading');
    assert.equal(by('settings[busy]'), '', 'a first cell holding controls is not a heading');
    await page.close();
});

test('selectors prefer id, then name, then a unique class, then an nth-of-type path', async () => {
    const page = await fixturePage();
    const entries = await extractControls(page);
    assert.equal(entries.find((e) => e.name === 'mode').selector, '[name="mode"]');
    const links = entries.filter((e) => e.label.endsWith('link'));
    assert.equal(links.length, 2);
    for (const link of links) {
        assert.match(link.selector, /^#wrap > .*:nth-of-type\(\d+\)$/);
    }
    const roleButton = entries.find((e) => e.label === 'Role button');
    assert.match(roleButton.selector, /^#wrap > div:nth-of-type\(\d+\)$/);
    for (const entry of entries) {
        assert.equal(await page.locator(entry.selector).count(), 1, `selector ${entry.selector} is not unique`);
    }
    await page.close();
});

test('tab is the nearest fieldset legend, labelled container or active tab, else null', async () => {
    const page = await fixturePage();
    const entries = await extractControls(page);
    const tab = (name) => entries.find((e) => e.name === name).tab;
    assert.equal(tab('panel_field'), 'Media Styles', 'a section gives its heading');
    assert.equal(tab('legend_field'), 'Toolbar', 'a fieldset gives its legend');
    assert.equal(tab('region_field'), 'Appearance', 'aria-labelledby wins over the heading');
    assert.equal(tab('plain_field'), 'Behavior', 'a plain div heading is not a tab; the active tab is');
    assert.equal(entries.find((e) => e.id === 'ml_gallery_filter').tab, 'Behavior');
    await page.close();
    const bare = await fixturePage('<input name="q" aria-label="Q">');
    assert.equal((await extractControls(bare))[0].tab, null);
    await bare.close();
    const roleTab = await fixturePage('<div role="tablist"><span role="tab" aria-selected="true">Advanced</span></div><div><input name="q" aria-label="Q"></div>');
    assert.equal((await extractControls(roleTab)).find((e) => e.name === 'q').tab, 'Advanced');
    await roleTab.close();
});

test('a page whose waitFor never appears is reported, the others are mapped', async () => {
    const fixtures = {
        'admin.php?page=good': '<input name="a" aria-label="Good field">',
        'admin.php?page=bad': '<p>nothing here</p>',
    };
    const config = {
        adminPages: [
            { name: 'Good', path: 'admin.php?page=good', waitFor: 'input' },
            { name: 'Bad', path: 'admin.php?page=bad', waitFor: '#never-appears' },
            { name: 'Good again', path: 'admin.php?page=good&id={{gallery.basic}}', waitFor: 'input' },
        ],
    };
    const opened = [];
    const openPage = async (url) => {
        opened.push(url);
        const key = url.split('/wp-admin/')[1].replace(/&id=.*/, '');
        return fixturePage(fixtures[key]);
    };
    const map = await mapPages({ config, refs: { 'gallery.basic': 7 }, baseUrl: 'http://x.test', openPage, timeout: 300 });
    assert.deepEqual(map.pages.map((p) => [p.name, p.ok]), [['Good', true], ['Bad', false], ['Good again', true]]);
    assert.match(map.pages[1].error, /never-appears/);
    assert.equal(map.pages[1].entries.length, 0);
    assert.equal(map.pages[0].entries[0].label, 'Good field');
    assert.equal(opened[2], 'http://x.test/wp-admin/admin.php?page=good&id=7');
});

test('a timed-out wait still records what loaded', async () => {
    const config = { adminPages: [{ name: 'P', path: 'a.php', waitFor: '#never' }] };
    const openPage = async () => fixturePage('<input name="a" aria-label="Loaded field">');
    const map = await mapPages({ config, refs: {}, baseUrl: 'http://x.test', openPage, timeout: 300 });
    const [p] = map.pages;
    assert.equal(p.ok, false);
    assert.equal(p.partial, true);
    assert.match(p.error, /never/);
    assert.ok(p.entries.some((e) => e.label === 'Loaded field'));
});

test('a failed click keeps what earlier clicks opened', async () => {
    const config = { adminPages: [{ name: 'P', path: 'a.php', waitFor: '#first', actions: [{ click: '#first' }, { click: '#missing' }, { click: '#first' }] }] };
    const openPage = async () => {
        const page = await fixturePage(
            `<button id="first" onclick="document.body.insertAdjacentHTML('beforeend', '<input aria-label=&quot;Opened field&quot;>')">Open</button>`,
        );
        page.setDefaultTimeout(300);
        return page;
    };
    const map = await mapPages({ config, refs: {}, baseUrl: 'http://x.test', openPage, timeout: 300 });
    const [p] = map.pages;
    assert.equal(p.ok, false);
    assert.equal(p.partial, true);
    assert.match(p.error, /^click "#missing" failed: /);
    assert.equal(p.entries.filter((e) => e.label === 'Opened field').length, 1);
});

test('a login screen after a timed-out wait records nothing', async () => {
    const config = { adminPages: [{ name: 'P', path: 'a.php', waitFor: '#never' }] };
    const openPage = async () => fixturePage('<form id="loginform"><input name="log" aria-label="Username"></form>');
    const map = await mapPages({ config, refs: {}, baseUrl: 'http://x.test', openPage, timeout: 300 });
    const [p] = map.pages;
    assert.equal(p.ok, false);
    assert.notEqual(p.partial, true);
    assert.equal(p.entries.length, 0);
});

test('a theme 404 after a timed-out wait records nothing', async () => {
    const config = { adminPages: [{ name: 'P', path: 'a.php', waitFor: '#never' }] };
    const openPage = async () => fixturePage('<body class="error404"><form role="search"><input aria-label="Search"></form></body>');
    const map = await mapPages({ config, refs: {}, baseUrl: 'http://x.test', openPage, timeout: 300 });
    const [p] = map.pages;
    assert.equal(p.ok, false);
    assert.notEqual(p.partial, true);
    assert.equal(p.entries.length, 0);
});

test('a click that lands on the login screen records nothing', async () => {
    const config = { adminPages: [{ name: 'P', path: 'a.php', waitFor: '#first', actions: [{ click: '#missing' }] }] };
    const openPage = async () => {
        const page = await fixturePage('<button id="first">Open</button><form id="loginform"><input name="log" aria-label="Username"></form>');
        page.setDefaultTimeout(300);
        return page;
    };
    const map = await mapPages({ config, refs: {}, baseUrl: 'http://x.test', openPage, timeout: 300 });
    const [p] = map.pages;
    assert.equal(p.ok, false);
    assert.notEqual(p.partial, true);
    assert.equal(p.entries.length, 0);
});

test('controls in the screen options and help tabs are left out', async () => {
    const page = await fixturePage(
        '<div id="screen-meta-links"><button>Screen Options</button></div><div id="screen-meta"><input aria-label="Per page"></div><input aria-label="Real field">',
    );
    const labels = (await extractControls(page)).map((e) => e.label);
    assert.deepEqual(labels, ['Real field']);
    await page.close();
});

test('a timed-out wait with no controls is a plain failure', async () => {
    const config = { adminPages: [{ name: 'P', path: 'a.php', waitFor: '#never' }] };
    const openPage = async () => fixturePage('<p>nothing</p>');
    const map = await mapPages({ config, refs: {}, baseUrl: 'http://x.test', openPage, timeout: 300 });
    assert.equal(map.pages[0].ok, false);
    assert.notEqual(map.pages[0].partial, true);
});

test('an unknown placeholder fails that page only', async () => {
    const config = { adminPages: [{ name: 'P', path: 'a.php?id={{nope}}', waitFor: 'input' }] };
    const map = await mapPages({ config, refs: {}, baseUrl: 'http://x.test', openPage: async () => fixturePage('<input>'), timeout: 300 });
    assert.equal(map.pages[0].ok, false);
    assert.match(map.pages[0].error, /nope/);
});

test('row is the nearest container holding the control and its label', async () => {
    const page = await fixturePage(`
<div class="panel">
  <div class="setting is-hidden"><label for="back">Back to start</label><input type="hidden" name="back" value="0"><label class="switch"><input type="checkbox" id="back"></label></div>
  <div class="setting"><label for="thumbs">Thumbnails</label><label class="switch"><input type="checkbox" id="thumbs"></label></div>
</div>
<table class="form-table"><tbody>
  <tr><th scope="row"><label for="blogname">Site Title</label></th><td><input id="blogname" type="text"></td></tr>
  <tr id="row-tagline"><th><label for="tagline">Tagline</label></th><td><input id="tagline" type="text"></td></tr>
</tbody></table>
<ul><li><label class="opt"><input type="checkbox" name="wrapped"> Wrapped</label></li></ul>
<div class="pair"><span id="pair-label">Pair</span><input name="pair" aria-labelledby="pair-label"></div>
<div class="shared"><label for="a">A</label><input id="a"><label for="b">B</label><input id="b"></div>
<p><input name="aria_only" aria-label="Aria only"></p>`);
    const entries = await extractControls(page);
    const row = (sel) => entries.find((e) => e.selector === sel)?.row;

    assert.equal(row('#back'), 'div.setting:has(#back)', 'a state class is left out of the row selector');
    assert.equal(row('#thumbs'), 'div.setting:has(#thumbs)');
    assert.equal(row('#blogname'), 'tr:has(#blogname)', 'a form-table row is the tr');
    assert.equal(row('#tagline'), '#row-tagline', 'a row with an id uses it');
    assert.equal(row('[name="wrapped"]'), 'label.opt:has([name="wrapped"])', 'a wrapping label is the row');
    assert.equal(row('[name="pair"]'), 'div.pair:has([name="pair"])', 'aria-labelledby finds the row too');
    assert.equal(row('#a'), undefined, 'a container shared with another control is not a row');
    assert.equal(row('[name="aria_only"]'), undefined, 'no label element, no row');

    for (const entry of entries.filter((e) => e.row)) {
        assert.equal(await page.locator(entry.row).count(), 1, `row ${entry.row} is not unique`);
        assert.ok(await page.locator(entry.row).evaluate((r, sel) => r.contains(document.querySelector(sel)), entry.selector));
    }
    await page.close();
});

test('front pages are mapped after admin pages, at the site path, with their actions run', async () => {
    const fixtures = {
        '/wp-admin/admin.php?page=x': '<input name="a" aria-label="Admin field">',
        '/?page_id=11': `<div class="gallery"><a href="#" id="open" onclick="document.body.insertAdjacentHTML('beforeend', '<div class=lb><button aria-label=&quot;Back to start&quot;>|&lt;</button></div>'); return false;">Image</a></div>`,
    };
    const opened = [];
    const openPage = async (url) => {
        opened.push(url);
        return fixturePage(fixtures[url.replace('http://x.test', '')]);
    };
    const config = {
        adminPages: [{ name: 'Settings', path: 'admin.php?page=x', waitFor: 'input' }],
        frontPages: [{ name: 'Gallery page', path: '/?page_id={{page.gallery}}', waitFor: '.gallery', actions: [{ click: '#open' }] }],
    };
    const map = await mapPages({ config, refs: { 'page.gallery': 11 }, baseUrl: 'http://x.test/', openPage, timeout: 300 });

    assert.deepEqual(opened, ['http://x.test/wp-admin/admin.php?page=x', 'http://x.test/?page_id=11']);
    assert.deepEqual(map.pages.map((p) => [p.name, p.area, p.ok, p.path]), [
        ['Settings', 'admin', true, 'admin.php?page=x'],
        ['Gallery page', 'front', true, '/?page_id=11'],
    ]);
    assert.ok(map.pages[1].entries.some((e) => e.label === 'Back to start' && e.role === 'button'), 'the overlay the actions opened is mapped');
});

test('a failed step saves a screenshot and the full error, named after the page', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'map-failures-'));
    try {
        const config = { adminPages: [
            { name: 'Good', path: 'a.php', waitFor: '#ok' },
            { name: 'Slideshow Editor: Theme', path: 'b.php', waitFor: '#ok', actions: [{ click: '.hidden' }] },
        ] };
        const openPage = async () => {
            const page = await fixturePage('<button id="ok">Ok</button><div class="hidden" style="display:none">Theme</div>');
            page.setDefaultTimeout(300);
            return page;
        };
        const map = await mapPages({ config, refs: {}, baseUrl: 'http://x.test', openPage, timeout: 300, failuresDir: dir });
        assert.match(map.pages[1].error, /^click "\.hidden" failed: /);
        assert.deepEqual(readdirSync(dir).sort(), ['2-slideshow-editor-theme.jpg', '2-slideshow-editor-theme.txt']);
        const text = readFileSync(join(dir, '2-slideshow-editor-theme.txt'), 'utf8');
        assert.match(text, /^Slideshow Editor: Theme\n/);
        assert.match(text, /click "\.hidden" failed/);
        // The whole error, with the browser's own log of what it waited for: the map keeps only its first line.
        assert.match(text, /waiting for locator\('\.hidden'\)/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('without a failures folder nothing is saved', async () => {
    const config = { adminPages: [{ name: 'P', path: 'a.php', waitFor: '#never' }] };
    const map = await mapPages({ config, refs: {}, baseUrl: 'http://x.test', openPage: async () => fixturePage('<p>x</p>'), timeout: 300 });
    assert.equal(map.pages[0].ok, false);
});

test('a click something covers names what is in the way', async () => {
    const config = { adminPages: [{ name: 'P', path: 'a.php', waitFor: '#panel', actions: [{ click: '#panel' }] }] };
    const openPage = async () => {
        const page = await fixturePage('<button id="panel">Panel</button>'
            + '<div class="cover" style="position:fixed;inset:0;background:#fff">Loading</div>');
        page.setDefaultTimeout(500);
        return page;
    };
    const map = await mapPages({ config, refs: {}, baseUrl: 'http://x.test', openPage, timeout: 300 });
    assert.match(map.pages[0].error, /^click "#panel" failed: <div class="cover"> covers it, so the click can't reach it \(locator\.click: Timeout 500ms exceeded\.\)$/);
});

test('a popup that will not close is the page error, and the controls are still listed', async () => {
    const config = { adminPages: [{ name: 'P', path: 'a.php', waitFor: '#panel', actions: [{ click: '#panel' }] }] };
    const openPage = async () => fixturePage('<button id="panel">Panel</button>'
        + '<div role="dialog" aria-modal="true" class="optin" style="position:fixed;inset:0;background:#fff8">Sign up</div>');
    const map = await mapPages({ config, refs: {}, baseUrl: 'http://x.test', openPage, timeout: 300 });
    assert.equal(map.pages[0].error, 'A popup covers the page: div.optin');
    assert.equal(map.pages[0].partial, true);
});

test('a wait for a hidden element says it is there but hidden', async () => {
    const config = { adminPages: [{ name: 'P', path: '/front/', waitFor: '.metaslider' }] };
    const openPage = async () => fixturePage('<div class="metaslider" id="ms-4" style="display:none">Slides</div>');
    const map = await mapPages({ config, refs: {}, baseUrl: 'http://x.test', openPage, timeout: 300 });
    assert.equal(map.pages[0].error, 'wait_for ".metaslider" did not become visible within 0.3s: <div id="ms-4" class="metaslider"> is on the page but hidden');
});
