#!/usr/bin/env node
/**
 * Screenshots for a how-to, one PNG per step of a capture spec. Ported from Gallery's
 * docs/scripts/capture.mjs.
 *
 *   node bin/capture.mjs --spec <file> --refs <file> --base <url> --out <dir> --slug <slug> [--timeout <ms>]
 *
 * Writes <out>/images/<slug>-<name>.png and <out>/results.json = {steps: [{name, ok, error?, html?}]}.
 * A failing step is recorded (with the page's <body> at that moment) and the next step still runs.
 *
 * Spec: {baseUrl?, viewport?, maxHeight?, frameSelector?, steps: [{name, goto, waitFor?, actions?,
 * highlight?, clip?, maxHeight?, caption?}]}. With `actions`, `waitFor` must be on the page
 * before them and visible after (it may name the control they reveal). `goto` resolves against
 * <base>/wp-admin/ (or the spec's `baseUrl` when --base is missing), so `admin.php?page=x` and
 * `/front-page/` both work.
 * `frame: true` on an action uses the spec's `frameSelector` (default `iframe`). No login step:
 * Playground's --login has already signed the browser in.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { HIDE_FRONT_ADMIN_BAR_JS, launchBrowser } from '../lib/browser.mjs';
import { resolveDeep } from '../lib/placeholders.mjs';
import { runActions } from '../lib/actions.mjs';
import { isBlank } from '../lib/blank.mjs';
import { closePopups } from '../lib/popups.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const HIGHLIGHT_CSS = readFileSync(join(ROOT, 'highlight.css'), 'utf8');
const HTML_LIMIT = 200_000;
export const WAIT_FOR_MS = 15_000;
export const NAVIGATION_MS = 60_000;
export const DEFAULT_VIEWPORT = { width: 1440, height: 900 };

/**
 * The URL a spec's relative `goto` resolves against: <base>/wp-admin/, or the spec's own baseUrl.
 * @param {string|undefined} base Site root, e.g. http://127.0.0.1:9400
 * @param {{baseUrl?: string}} spec
 */
export function gotoBase(base, spec) {
    if (base) return `${base.replace(/\/+$/, '')}/wp-admin/`;
    if (spec.baseUrl) return spec.baseUrl;
    throw new Error('No base URL: pass --base or set the spec\'s baseUrl');
}

/**
 * Forces every <img> to load and decode, waits up to maxWaitMs, then gives decoded frames and
 * panel animations 200 ms to settle. Call once the viewport is at its final size.
 */
export async function loadImages(page, maxWaitMs = 8000) {
    await page.evaluate(async (maxWaitMs) => {
        const imgs = Array.from(document.images);
        imgs.forEach((img) => { img.loading = 'eager'; });
        await Promise.race([
            Promise.all(imgs.map((img) => img.decode().catch(() => {}))),
            new Promise((done) => setTimeout(done, maxWaitMs)),
        ]);
    }, maxWaitMs).catch(() => {});
    await page.waitForTimeout(200);
}

/** Runs `fn`, prefixing its error with what was being attempted. */
async function stage(label, fn) {
    try {
        return await fn();
    } catch (error) {
        throw new Error(`${label}: ${String(error.message).split('\n')[0]}`);
    }
}

async function shoot(page, step, spec) {
    const viewport = spec.viewport || DEFAULT_VIEWPORT;
    const maxHeight = step.maxHeight ?? spec.maxHeight;

    if (step.clip) {
        const target = page.locator(step.clip).first();
        await page.evaluate(() => window.scrollTo(0, 0));
        const box = await stage(`clip "${step.clip}"`, async () => {
            await target.waitFor({ state: 'visible' });
            return target.boundingBox();
        });
        if (maxHeight && box && box.height > maxHeight) {
            // page.screenshot's clip is limited to the viewport, so grow it to hold the cap.
            await page.setViewportSize({ width: viewport.width, height: Math.ceil(box.y + maxHeight) });
            await page.evaluate(() => window.scrollTo(0, 0));
            await loadImages(page);
            const b = await target.boundingBox();
            const png = await page.screenshot({ clip: { x: b.x, y: b.y, width: b.width, height: maxHeight } });
            await page.setViewportSize(viewport);
            return png;
        }
        await loadImages(page);
        return stage(`clip "${step.clip}"`, () => target.screenshot());
    }
    if (maxHeight) {
        const fullHeight = await page.evaluate(() => document.documentElement.scrollHeight);
        await loadImages(page);
        return page.screenshot({ clip: { x: 0, y: 0, width: viewport.width, height: Math.min(fullHeight, maxHeight) } });
    }
    await loadImages(page);
    return page.screenshot({ fullPage: true });
}

async function runStep(page, step, spec, { base, timeout, frameSelector }) {
    const url = new URL(step.goto, base).href;
    await stage(`goto ${url}`, () => page.goto(url, { waitUntil: 'networkidle' }));
    const actions = Array.isArray(step.actions) ? step.actions : [];
    const waitFor = async (state, when) => {
        try {
            await page.waitForSelector(step.waitFor, { state, timeout });
        } catch {
            const what = state === 'visible' ? 'become visible' : 'appear on the page';
            throw new Error(`waitFor "${step.waitFor}" did not ${what} within ${timeout / 1000}s${when}`);
        }
    };
    // With actions, waitFor may name the control they reveal (a field in a closed accordion):
    // it has to be on the page before the actions and visible after them.
    if (step.waitFor) await waitFor(actions.length ? 'attached' : 'visible', '');
    // A sign-up or welcome popup would dim the shot and block clicks. Only before the actions: a step may open a dialog
    // on purpose.
    await closePopups(page);
    if (actions.length) {
        // Settle images first: each late image reflows the page and moves the click target.
        await loadImages(page);
        await stage('actions', () => runActions(page, actions, { frameSelector, baseUrl: base }));
        if (step.waitFor) await waitFor('visible', ' after the actions');
    }
    await page.addStyleTag({ content: HIGHLIGHT_CSS });
    if (step.highlight) {
        await stage(`highlight "${step.highlight}"`, async () => {
            const target = page.locator(step.highlight).first();
            await target.evaluate((el) => {
                el.classList.add('ml-doc-highlight');
                // z-index needs a positioned element; leave absolute/fixed overlays where they are.
                if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
            });
            await target.scrollIntoViewIfNeeded();
        });
    }
    return shoot(page, step, spec);
}

/**
 * @param {{spec: object, refs: Record<string, string|number>, base?: string, out: string, slug: string,
 *   timeout?: number, launch?: () => Promise<import('@playwright/test').Browser>}} options
 * @returns {Promise<{error?: string, steps: {name: string, ok: boolean, error?: string, html?: string}[]}>}
 *   Always written to <out>/results.json, whatever fails. A top-level `error` is a spec or
 *   browser failure; every step then carries it too.
 */
export async function capture({ spec, refs, base, out, slug, timeout = WAIT_FOR_MS, launch = launchBrowser }) {
    const imagesDir = join(out, 'images');
    mkdirSync(imagesDir, { recursive: true });
    const write = (results) => {
        writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
        return results;
    };

    if (!Array.isArray(spec.steps)) {
        return write({ error: 'The spec has no "steps" list.', steps: [] });
    }
    // Every step not yet recorded is failed with `message`, so results.json always lists them all.
    const failRest = (results, message) => {
        for (const step of spec.steps.slice(results.steps.length)) {
            results.steps.push({ name: step.name, ok: false, error: message });
        }
        return write({ error: message, ...results });
    };

    let resolved;
    let url;
    try {
        resolved = resolveDeep(spec, refs);
        url = gotoBase(base, resolved);
    } catch (error) {
        return failRest({ steps: [] }, error.message);
    }

    const frameSelector = resolved.frameSelector || 'iframe';
    const viewport = resolved.viewport || DEFAULT_VIEWPORT;
    const results = { steps: [] };
    let browser;
    let page;
    try {
        browser = await launch();
        const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
        await context.addInitScript(HIDE_FRONT_ADMIN_BAR_JS);
        page = await context.newPage();
        page.setDefaultTimeout(timeout);
        page.setDefaultNavigationTimeout(NAVIGATION_MS);
    } catch (error) {
        await browser?.close().catch(() => {});
        return failRest(results, `Could not start the browser: ${String(error.message).split('\n')[0]}`);
    }

    try {
        for (const step of resolved.steps) {
            const result = { name: step.name, ok: false };
            results.steps.push(result);
            try {
                const file = join(imagesDir, `${slug}-${String(step.name).replace(/\.png$/i, '')}.png`);
                rmSync(file, { force: true });
                const png = await runStep(page, step, resolved, { base: url, timeout, frameSelector });
                if (isBlank(png)) throw new Error('screenshot looks blank');
                writeFileSync(file, png);
                result.ok = true;
                console.log(`ok     ${step.name}`);
            } catch (error) {
                result.error = String(error.message).split('\n')[0];
                result.html = await page.evaluate(() => document.body?.outerHTML ?? '')
                    .then((html) => html.slice(0, HTML_LIMIT))
                    .catch(() => '');
                await page.setViewportSize(viewport).catch(() => {});
                console.log(`FAILED ${step.name}: ${result.error}`);
            }
        }
    } catch (error) {
        return failRest(results, String(error.message).split('\n')[0]);
    } finally {
        await browser.close().catch(() => {});
    }
    return write(results);
}

async function main() {
    const { values } = parseArgs({
        options: {
            spec: { type: 'string' },
            refs: { type: 'string' },
            base: { type: 'string' },
            out: { type: 'string' },
            slug: { type: 'string' },
            timeout: { type: 'string' },
        },
    });
    for (const key of ['spec', 'refs', 'out', 'slug']) {
        if (!values[key]) {
            console.error('Usage: capture.mjs --spec <file> --refs <file> --base <url> --out <dir> --slug <slug> [--timeout <ms>]');
            process.exit(2);
        }
    }
    await capture({
        spec: JSON.parse(readFileSync(values.spec, 'utf8')),
        refs: JSON.parse(readFileSync(values.refs, 'utf8')),
        base: values.base,
        out: resolvePath(values.out),
        slug: values.slug,
        timeout: values.timeout ? Number(values.timeout) : WAIT_FOR_MS,
    });
}

if (process.argv[1] && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
}
