/**
 * Maps a page's controls, then opens what is closed (details, tabs, collapsed toggles, closed postboxes)
 * and maps again, so controls behind a click are listed too. Then it turns on each switch or checkbox that is off,
 * one at a time, records what appears and turns it off again. Nothing is saved: no form is submitted.
 */
import { extractControls, selectorFor } from './ui-map.mjs';

/** The most opening clicks per page. */
export const MAX_OPENS = 40;

/** The most switches turned on per page. */
export const MAX_SWITCHES = 40;

const OPENERS = 'details:not([open]) > summary, [role=tab]:not([aria-selected=true]), [aria-expanded=false], .postbox.closed .handlediv, '
    + 'a.nav-tab[href^="#"]:not(.nav-tab-active), '
    // A tab list built from a plain list of "#" links, the current item marked with a class (MetaSlider's slide tabs).
    + ':is(ul, ol)[class*=tab] > li:not(.selected, .active, .current, [class*=-active]) > a[href="#"]';
// WordPress's own furniture: the admin menu and bar, the footer, and the Screen Options and Help tabs and panels.
const CHROME = '#adminmenuwrap, #wpadminbar, #wpfooter, #screen-meta-links, #screen-meta';
const RISKY_TEXT = /save|update|publish|delete|remove|submit/i;
const SETTLE_MS = 150;

/**
 * Entries visible on load, then those a click on a closed opener reveals (each with `opened_by`: the opener's
 * selector). Deduplicated by selector; the first sighting wins.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<import('./ui-map.mjs').Entry[]>}
 */
export async function mapWithOpened(page) {
    const entries = await extractControls(page);
    const seen = new Set(entries.map((e) => e.selector));

    const openers = [];
    for (const handle of await page.$$(OPENERS)) {
        const safe = await handle.evaluate((el, { chrome, risky }) => {
            if (el.closest(chrome)) return false;
            if (el.matches('a[href]')) {
                const href = el.getAttribute('href');
                if (href !== '' && !href.startsWith('#')) return false;
            }
            if (el.matches('[type=submit]') || (el.matches('button') && el.type === 'submit' && el.form)) return false;
            const text = `${el.textContent} ${el.value ?? ''} ${el.getAttribute('aria-label') ?? ''}`;
            return !new RegExp(risky, 'i').test(text);
        }, { chrome: CHROME, risky: RISKY_TEXT.source });
        if (safe) openers.push({ handle, selector: await selectorFor(page, handle) });
    }

    // A hash change (a hash tab) stays on the page; only another origin, path or query is navigating away.
    const placeOf = (url) => { const u = new URL(url); return u.origin + u.pathname + u.search; };
    const startPlace = placeOf(page.url());
    let opens = 0;
    for (const { handle, selector } of openers) {
        if (opens >= MAX_OPENS) break;
        if (!(await handle.isVisible().catch(() => false))) continue;
        try {
            await handle.click({ timeout: 2000 });
        } catch {
            continue;
        }
        opens += 1;
        await page.waitForTimeout(SETTLE_MS);
        if (placeOf(page.url()) !== startPlace) return entries; // the click navigated away; nothing more can be read here
        await record(page, entries, seen, selector);
    }

    let switches = 0;
    for (const entry of await extractControls(page)) {
        if (switches >= MAX_SWITCHES) break;
        if (!['checkbox', 'switch'].includes(entry.role)) continue;
        if ((await switchState(page, entry.selector)) !== false) continue;
        try {
            await page.click(entry.selector, { timeout: 2000 });
        } catch {
            continue;
        }
        switches += 1;
        await page.waitForTimeout(SETTLE_MS);
        if (placeOf(page.url()) !== startPlace) break;
        if ((await switchState(page, entry.selector)) !== true) continue; // the click did not turn it on
        await record(page, entries, seen, entry.selector);
        // Off again, so the next switch is credited only with what it reveals itself.
        await page.click(entry.selector, { timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(SETTLE_MS);
        if (placeOf(page.url()) !== startPlace) break;
    }
    return entries;
}

/** Adds the controls not seen yet, each opened by `opener`. */
async function record(page, entries, seen, opener) {
    for (const entry of await extractControls(page)) {
        if (seen.has(entry.selector)) continue;
        seen.add(entry.selector);
        entries.push({ ...entry, opened_by: opener });
    }
}

/**
 * Whether the switch or checkbox at `selector` (or the one its label is for) is on, or null when it is not one worth
 * turning on: disabled, a list table's row checkbox, or part of WordPress's own furniture.
 * @returns {Promise<boolean|null>}
 */
async function switchState(page, selector) {
    return page.evaluate(({ selector, chrome }) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const input = el.tagName === 'LABEL' ? (el.control ?? el.querySelector('input')) : el;
        if (!input || input.closest(chrome) || input.closest('.check-column, .wp-list-table')) return null;
        if (input.disabled || input.getAttribute('aria-disabled') === 'true') return null;
        if (input.tagName === 'INPUT' && input.type === 'checkbox') return input.checked;
        if (input.getAttribute('role') === 'switch') return input.getAttribute('aria-checked') === 'true';
        return null;
    }, { selector, chrome: CHROME });
}
