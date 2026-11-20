/**
 * Closes the onboarding and sign-up popups a plugin shows on a fresh site, which would dim every screenshot and
 * block clicks. A popup is an open modal dialog, or a fixed or absolute element over most of the viewport with a
 * see-through background (a backdrop). WordPress's own media and link modals are left alone: a step opens them on
 * purpose.
 */
import { selectorFor } from './ui-map.mjs';

const SETTLE_MS = 300;

/** The words a close button says, in its text, aria-label, title or class. */
const CLOSE_WORDS = /^(close|dismiss|no,? thanks?|no thank you|skip|not now|maybe later|later|cancel|×|✕|✖|x)$/i;
const CLOSE_CLASS = /(^|[-_\s])(close|dismiss)([-_\s]|$)/i;

/**
 * The popups covering the page, topmost first, as element handles.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<import('@playwright/test').ElementHandle[]>}
 */
async function findPopups(page) {
    const list = await page.evaluateHandle(() => {
        const KEEP = '#wpadminbar, #adminmenuwrap, .media-modal, .media-modal-backdrop, #wp-link-wrap, #wp-link-backdrop';
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const shown = (el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
        };
        // Laid over the page: itself fixed or absolute, or inside something fixed.
        const fixedish = (el) => {
            if (['fixed', 'absolute'].includes(getComputedStyle(el).position)) return true;
            for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
                if (getComputedStyle(n).position === 'fixed') return true;
            }
            return false;
        };
        const coverage = (el) => {
            const r = el.getBoundingClientRect();
            const w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
            const h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
            return (w * h) / (vw * vh);
        };
        const seeThrough = (el) => {
            const style = getComputedStyle(el);
            if (style.backdropFilter && style.backdropFilter !== 'none') return true;
            const m = style.backgroundColor.match(/rgba?\(([^)]+)\)/);
            const alpha = m ? Number(m[1].split(/[\s,/]+/).filter(Boolean)[3] ?? 1) : 0;
            return alpha > 0 && alpha < 1;
        };
        const found = [];
        for (const el of document.body.querySelectorAll('*')) {
            if (el.closest(KEEP) || !shown(el)) continue;
            const dialog = el.matches('dialog:modal, [aria-modal=true], [role=dialog], [role=alertdialog]') && fixedish(el);
            const backdrop = ['fixed', 'absolute'].includes(getComputedStyle(el).position) && coverage(el) >= 0.5 && seeThrough(el);
            if (dialog || backdrop) found.push(el);
        }
        // Topmost first: what sits at the middle of the viewport, then the rest.
        const top = document.elementFromPoint(vw / 2, vh / 2);
        found.sort((a, b) => Number(b.contains(top)) - Number(a.contains(top)));
        // An element inside another popup is part of it.
        return found.filter((el) => !found.some((other) => other !== el && other.contains(el)));
    });
    const props = await list.getProperties();
    const handles = [...props.values()].map((p) => p.asElement()).filter(Boolean);
    await list.dispose();
    return handles;
}

/** A visible close button inside `popup`, or null. */
async function closeButton(popup) {
    for (const button of await popup.$$('button, a, [role=button], input[type=button], .close, [class*=close], [class*=dismiss]')) {
        const says = await button.evaluate((el, { words, cls }) => {
            const text = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
            if (el.matches('[type=submit]')) return false;
            const href = el.getAttribute('href');
            if (el.tagName === 'A' && href && href !== '#' && !href.startsWith('javascript:')) return false;
            const re = new RegExp(words, 'i');
            return [text(el.textContent), text(el.getAttribute('aria-label')), text(el.getAttribute('title')), text(el.value)].some((t) => re.test(t))
                || new RegExp(cls, 'i').test(typeof el.className === 'string' ? el.className : '');
        }, { words: CLOSE_WORDS.source, cls: CLOSE_CLASS.source });
        if (says && (await button.isVisible())) return button;
    }
    return null;
}

/**
 * Closes any popup covering the page: its close button, else Escape. Throws "A popup covers the page: <selector>"
 * when one is still open, so a screenshot is never dimmed without a word.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<number>} how many popups were closed
 */
export async function closePopups(page) {
    let closed = 0;
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const popups = await findPopups(page);
        if (popups.length === 0) return closed;
        let button = null;
        for (const popup of popups) {
            button = await closeButton(popup);
            if (button) break;
        }
        if (button) {
            await button.click({ timeout: 2000 }).catch(() => {});
        } else {
            await page.keyboard.press('Escape');
        }
        await page.waitForTimeout(SETTLE_MS);
        const after = await findPopups(page);
        if (after.length < popups.length) {
            closed += popups.length - after.length;
            continue;
        }
        if (!button) throw new Error(`A popup covers the page: ${await selectorFor(page, after[0])}`);
        // The button did nothing: try Escape before giving up.
        await page.keyboard.press('Escape');
        await page.waitForTimeout(SETTLE_MS);
        const still = await findPopups(page);
        if (still.length >= popups.length) throw new Error(`A popup covers the page: ${await selectorFor(page, still[0])}`);
        closed += popups.length - still.length;
    }
    const left = await findPopups(page);
    if (left.length) throw new Error(`A popup covers the page: ${await selectorFor(page, left[0])}`);
    return closed;
}
