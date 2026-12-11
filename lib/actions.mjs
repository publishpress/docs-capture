/**
 * Page actions shared by the UI map, capture and video: the verbs of a capture spec's
 * `actions` list (`click`, `type`, `set`, `select`, `hover`, `scrollTo`, `key`, `wait`,
 * `goto`). Ported from Gallery's capture.mjs and video.mjs.
 */

export const ACTION_VERBS = ['click', 'type', 'set', 'select', 'hover', 'scrollTo', 'key', 'wait', 'goto'];

/**
 * Drives a field to an absolute value rather than toggling or appending, so a run is
 * repeatable whatever state the previous run left behind. Checkboxes go through the DOM
 * because toggle-switch markup hides the real input behind its label; the change event is
 * what admin JS listens for.
 */
export async function setValue(locator, value) {
    const want = String(value ?? '');
    const type = await locator.evaluate((el) => el.type || '');
    if (type === 'checkbox' || type === 'radio') {
        await locator.evaluate((el, v) => {
            const on = v === '1' || v === 'true';
            if (el.checked !== on) {
                el.checked = on;
                el.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }, want);
        return;
    }
    await locator.fill(want);
    await locator.dispatchEvent('change');
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {object} action One action, e.g. `{click: '.sel'}` or `{set: '#field', value: '1', frame: true}`.
 * @param {{frameSelector?: string, baseUrl?: string, waitUntil?: string, timeout?: number}} options
 *   `frame: true` uses `frameSelector`; `goto` resolves against `baseUrl` and waits for
 *   `waitUntil` (default `networkidle`). `timeout` limits the wait for a goto action's `waitFor` selector.
 */
export async function runAction(page, action, { frameSelector = 'iframe', baseUrl, waitUntil = 'networkidle', timeout } = {}) {
    const verb = ACTION_VERBS.find((v) => v in action);
    if (!verb) {
        console.warn('    ! skipping action with no known verb:', JSON.stringify(action));
        return;
    }
    if (verb === 'wait') {
        await page.waitForTimeout(Number(action.wait) || 0);
        return;
    }
    if (verb === 'key') {
        await page.keyboard.press(String(action.key));
        return;
    }
    if (verb === 'goto') {
        await page.goto(new URL(String(action.goto), baseUrl).href, { waitUntil });
        if (action.waitFor) {
            await page.waitForSelector(action.waitFor, { state: 'visible', timeout: timeout ?? 15000 });
        }
        return;
    }

    const selector = action[verb];
    const locator = (action.frame
        ? page.frameLocator(typeof action.frame === 'string' ? action.frame : frameSelector).locator(selector)
        : page.locator(selector)).first();

    if (verb === 'click') {
        await locator.click();
    } else if (verb === 'hover') {
        await locator.hover();
    } else if (verb === 'type') {
        await locator.click();
        await locator.type(String(action.value ?? ''), { delay: 30 });
    } else if (verb === 'set') {
        await setValue(locator, action.value);
    } else if (verb === 'select') {
        await locator.selectOption(String(action.value));
    } else if (verb === 'scrollTo') {
        await locator.scrollIntoViewIfNeeded();
    }
}

/** Runs actions in order. */
export async function runActions(page, actions, options = {}) {
    for (const action of actions) {
        await runAction(page, action, options);
    }
}
