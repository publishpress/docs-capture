#!/usr/bin/env node
/**
 * Builds a map of a plugin's controls: its admin pages, then its front pages.
 *
 *   node bin/ui-map.mjs --config <howto.json> --refs <refs.json> --base <url> --out <file>
 *
 * Writes {pages: [{name, path, area, ok, partial?, error?, entries}]}, `area` being 'admin' or 'front'. A page that fails (its
 * wait_for never appears, an action throws, a placeholder is unknown) is listed with ok:false and its error; the other pages are
 * still mapped. When a wait_for times out or an action throws, what had loaded is still recorded and the page is marked
 * partial:true (ok stays false, error names the failed step). A login screen, an unknown placeholder or a page that will
 * not open records nothing and is not partial. With a failures folder, each failed page also leaves a screenshot there and the
 * whole error (the map keeps its first line), as <n>-<page name>.jpg and .txt, n counting the pages from 1.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { HIDE_FRONT_ADMIN_BAR_JS, launchBrowser } from '../lib/browser.mjs';
import { loadConfig } from '../lib/config.mjs';
import { resolve, resolveDeep } from '../lib/placeholders.mjs';
import { ACTION_VERBS, runAction } from '../lib/actions.mjs';
import { mapWithOpened } from '../lib/open-closed.mjs';
import { closePopups } from '../lib/popups.mjs';

const WAIT_FOR_MS = 15_000;

/** An element as the browser's log shows it, at most 200 characters. */
function shortTag(tag) {
    return tag.length > 200 ? `${tag.slice(0, 199)}…>` : tag;
}

/** The element covering the target, from the browser's log of a click that timed out, or null. */
function blocker(message) {
    const found = [...String(message).matchAll(/-\s*(<\w[^>]*>)[^\n]*\bintercepts pointer events/g)];
    return found.length ? shortTag(found[found.length - 1][1]) : null;
}

/** The element a wait found but couldn't see, from the browser's log, or null. */
function hiddenTarget(message) {
    const found = String(message).match(/resolved to hidden (<\w[^>]*>)/);
    return found ? shortTag(found[1]) : null;
}

/** A page name as a file name: lower case, words joined by dashes. */
function fileName(name) {
    return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'page';
}

/** What a failed page showed, for a person to look at later. Never fails the map. */
async function saveFailure(dir, index, result, page, detail) {
    try {
        mkdirSync(dir, { recursive: true });
        const base = join(dir, `${index}-${fileName(result.name)}`);
        writeFileSync(`${base}.txt`, `${result.name}\n${page ? page.url() : result.path}\n\n${detail}\n`);
        if (page) await page.screenshot({ path: `${base}.jpg`, type: 'jpeg', quality: 70 });
    } catch {
        // A screenshot that can't be taken (page closed, disk full) leaves the map as it is.
    }
}

/**
 * @param {{config: {adminPages: object[], frontPages?: object[]}, refs: Record<string, string|number>, baseUrl: string,
 *   openPage: (url: string) => Promise<import('@playwright/test').Page>, timeout?: number, failuresDir?: string}} options
 *   `openPage` returns a page loaded at `url`; the caller owns the browser.
 */
export async function mapPages({ config, refs, baseUrl, openPage, timeout = WAIT_FOR_MS, failuresDir }) {
    const pages = [];
    const site = baseUrl.replace(/\/+$/, '');
    const all = [
        ...config.adminPages.map((p) => ({ ...p, area: 'admin' })),
        ...(config.frontPages ?? []).map((p) => ({ ...p, area: 'front' })),
    ];
    for (const entry of all) {
        const result = { name: entry.name, path: entry.path, area: entry.area, ok: false, entries: [] };
        pages.push(result);
        let page;
        let detail = null;
        try {
            result.path = resolve(entry.path, refs);
            // A front page's path is site-relative (it starts with /); an admin page's is under /wp-admin/.
            page = await openPage(entry.area === 'front' ? `${site}${result.path}` : `${site}/wp-admin/${result.path}`);
            let failure = null;
            try {
                await page.waitForSelector(entry.waitFor, { state: 'visible', timeout });
            } catch (error) {
                failure = `wait_for "${entry.waitFor}" did not become visible within ${timeout / 1000}s`;
                detail = `${failure}\n\n${error.message}`;
                // The AI sees only this line: say when the element is there but hidden.
                const hidden = hiddenTarget(error.message);
                if (hidden) failure += `: ${hidden} is on the page but hidden`;
            }
            // A sign-up or welcome popup blocks clicks; close it before the actions run.
            if (!failure) {
                try {
                    await closePopups(page);
                } catch (error) {
                    failure = String(error.message);
                    detail = failure;
                }
            }
            if (!failure && entry.actions) {
                for (const action of resolveDeep(entry.actions, refs)) {
                    try {
                        await runAction(page, action, { baseUrl });
                    } catch (error) {
                        const verb = ACTION_VERBS.find((v) => v in action);
                        const first = String(error.message).split('\n')[0];
                        // The AI sees only this line: name what covers the target (a dialog, a notice), so it can close it.
                        const cover = blocker(error.message);
                        failure = `${verb} "${action[verb]}" failed: ${cover ? `${cover} covers it, so the ${verb} can't reach it (${first})` : first}`;
                        detail = `${verb} "${action[verb]}" failed: ${error.message}`;
                        break;
                    }
                }
            }
            // A login, wp-die or 404 screen has nothing worth mapping, whichever step ended up there.
            if (failure && (await page.locator('#loginform, .wp-die-message, body.error404').count().catch(() => 0))) {
                throw new Error(failure);
            }
            result.entries = await mapWithOpened(page);
            if (failure) {
                result.error = failure;
                if (result.entries.length > 0) result.partial = true;
            } else {
                result.ok = true;
            }
        } catch (error) {
            result.error = String(error.message).split('\n')[0];
            detail ??= String(error.message);
        } finally {
            if (failuresDir && !result.ok) await saveFailure(failuresDir, pages.length, result, page, detail ?? result.error);
            await page?.close().catch(() => {});
        }
    }
    return { pages };
}

/** Non-zero when no page could be mapped; a page that mapped partly counts as mapped. */
export function exitCodeFor(map) {
    return map.pages.some((page) => page.ok || page.partial) ? 0 : 1;
}

/**
 * `mapPages` with its own Chromium (1440×900), closed before returning.
 * @param {{config: {adminPages: object[], frontPages?: object[]}, refs: Record<string, string|number>, baseUrl: string,
 *   failuresDir?: string}} options
 */
export async function buildMap({ config, refs, baseUrl, failuresDir }) {
    const browser = await launchBrowser();
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        // Front pages are mapped as captures see them: without the admin bar.
        await context.addInitScript(HIDE_FRONT_ADMIN_BAR_JS);
        const openPage = async (url) => {
            const page = await context.newPage();
            try {
                await page.goto(url, { waitUntil: 'load' });
            } catch (error) {
                await page.close();
                throw error;
            }
            return page;
        };
        return await mapPages({ config, refs, baseUrl, openPage, failuresDir });
    } finally {
        await browser.close();
    }
}

async function main() {
    const { values } = parseArgs({
        options: {
            config: { type: 'string' },
            refs: { type: 'string' },
            base: { type: 'string' },
            out: { type: 'string' },
        },
    });
    for (const key of ['config', 'refs', 'base', 'out']) {
        if (!values[key]) {
            console.error('Usage: ui-map.mjs --config <howto.json> --refs <refs.json> --base <url> --out <file>');
            process.exit(2);
        }
    }
    const config = loadConfig(readFileSync(values.config, 'utf8'));
    const refs = JSON.parse(readFileSync(values.refs, 'utf8'));

    const map = await buildMap({ config, refs, baseUrl: values.base, failuresDir: join(dirname(resolvePath(values.out)), 'failures') });
    mkdirSync(dirname(resolvePath(values.out)), { recursive: true });
    writeFileSync(values.out, JSON.stringify(map, null, 2));
    for (const page of map.pages) {
        console.log(`${page.ok ? 'ok    ' : 'FAILED'} ${page.name}: ${page.ok ? `${page.entries.length} controls` : page.error}`);
    }
    process.exitCode = exitCodeFor(map);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    main().catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
}
