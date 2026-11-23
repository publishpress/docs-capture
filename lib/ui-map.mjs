/**
 * Lists the visible controls of the page a Playwright `page` is on, each with a human label
 * and a selector that matches exactly one element.
 *
 * `row` is the nearest container holding the control and its label (a settings row, a form-table
 * `tr`, a wrapping `label`), for a screenshot of just that row. It is left out when the label is
 * not an element or that container also holds another form control.
 *
 * A checkbox styled as a switch often hides its own input and shows only its label: it is listed by that label's
 * selector, which is what a reader clicks.
 *
 * `opened_by` is the selector of the closed panel, tab or details a click on which revealed the control, or of the
 * switch that turning on revealed it; it is set by `mapWithOpened`, not here.
 *
 * @typedef {{label: string, role: string, selector: string, id: string|null, name: string|null, tab: string|null, row?: string, opened_by?: string}} Entry
 */

const CONTROLS = 'input, select, textarea, button, a[href], [role=button], [role=tab], [role=switch]';

/**
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<Entry[]>}
 */
export async function extractControls(page) {
    return page.evaluate(inPage, { controlSelector: CONTROLS });
}

/**
 * The selector `extractControls` would give an element, so an opener is named the same way as a control.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').ElementHandle} handle
 * @returns {Promise<string>}
 */
export async function selectorFor(page, handle) {
    return page.evaluate(inPage, { controlSelector: CONTROLS, target: handle });
}

function inPage({ controlSelector, target }) {
    const clean = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
    const esc = (value) => CSS.escape(value);
    const count = (selector) => document.querySelectorAll(selector).length;

    const visible = (el) => {
        if (el.tagName === 'INPUT' && el.type === 'hidden') return false;
        if (el.closest('#adminmenuwrap, #wpadminbar, #wpfooter, #screen-meta-links, #screen-meta')) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && el.checkVisibility({ visibilityProperty: true });
    };

    const textOf = (el) => {
        if (el.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(el.type)) return clean(el.value);
        return clean(el.textContent);
    };

    // The element that labels a control, for finding its row: label[for], a wrapping label, or aria-labelledby.
    const labelElementOf = (el) => {
        if (el.id) {
            const forLabel = document.querySelector(`label[for="${esc(el.id)}"]`);
            if (forLabel && clean(forLabel.textContent)) return forLabel;
        }
        const wrapping = el.closest('label');
        if (wrapping) return wrapping;
        const by = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)[0];
        return by ? document.getElementById(by) : null;
    };

    const labelOf = (el) => {
        if (el.id) {
            const forLabel = document.querySelector(`label[for="${esc(el.id)}"]`);
            if (forLabel && clean(forLabel.textContent)) return clean(forLabel.textContent);
        }
        const wrapping = el.closest('label');
        if (wrapping) {
            const clone = wrapping.cloneNode(true);
            clone.querySelectorAll('input, select, textarea, button').forEach((c) => c.remove());
            if (clean(clone.textContent)) return clean(clone.textContent);
        }
        if (clean(el.getAttribute('aria-label'))) return clean(el.getAttribute('aria-label'));
        const by = el.getAttribute('aria-labelledby');
        if (by) {
            const text = clean(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' '));
            if (text) return text;
        }
        return textOf(el) || rowHeadingOf(el) || clean(el.getAttribute('title')) || clean(el.getAttribute('placeholder')) || '';
    };

    // A settings table names its fields in the row's first cell, with no label element: that cell's text, when it holds
    // no controls itself. Only for form fields: a link or button has its own text.
    const rowHeadingOf = (el) => {
        if (!['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) return '';
        const cell = el.closest('td, th');
        const row = cell?.parentElement;
        if (!row || row.tagName !== 'TR') return '';
        const heading = row.cells[0];
        if (!heading || heading === cell || heading.querySelector(FORM_CONTROLS)) return '';
        return clean(heading.textContent);
    };

    const roleOf = (el) => {
        const explicit = el.getAttribute('role');
        if (explicit) return explicit;
        const tag = el.tagName.toLowerCase();
        if (tag === 'a') return 'link';
        if (tag === 'select') return 'select';
        if (tag === 'textarea') return 'textbox';
        if (tag === 'button') return 'button';
        if (['checkbox', 'radio'].includes(el.type)) return el.type;
        if (['button', 'submit', 'reset'].includes(el.type)) return 'button';
        return 'textbox';
    };

    const pathOf = (el) => {
        const parts = [];
        let node = el;
        while (node && node !== document.body && node !== document.documentElement) {
            if (node !== el && node.id && count(`#${esc(node.id)}`) === 1) {
                parts.unshift(`#${esc(node.id)}`);
                return parts.join(' > ');
            }
            const tag = node.tagName.toLowerCase();
            const index = [...node.parentElement.children].filter((c) => c.tagName === node.tagName).indexOf(node) + 1;
            parts.unshift(`${tag}:nth-of-type(${index})`);
            node = node.parentElement;
        }
        parts.unshift('body');
        return parts.join(' > ');
    };

    // Same idea as Jidocs's SelectorStability: classes that change with UI state cannot name a row.
    const STATE_NAMES = ['active', 'open', 'selected', 'current', 'expanded', 'collapsed', 'disabled', 'checked', 'focus', 'hover'];
    const isStateClass = (c) => c.startsWith('is-') || c.startsWith('has-') || STATE_NAMES.includes(c) || /-(active|open|selected|current)$/.test(c);
    const FORM_CONTROLS = 'input, select, textarea, button, [role=button], [role=switch]';
    const STOP = new Set(['BODY', 'HTML', 'FORM']);

    const rowOf = (el, controlSel) => {
        const label = labelElementOf(el);
        if (!label) return null;
        let node = label.contains(el) ? label : el.parentElement;
        while (node && !STOP.has(node.tagName) && !node.contains(label)) node = node.parentElement;
        if (!node || STOP.has(node.tagName)) return null;
        const others = [...node.querySelectorAll(FORM_CONTROLS)].filter((c) => c !== el && visible(c));
        if (others.length > 0) return null;
        if (node.id && count(`#${esc(node.id)}`) === 1) return `#${esc(node.id)}`;
        const tag = node.tagName.toLowerCase();
        const classes = [...node.classList].filter((c) => !isStateClass(c));
        const byHas = `${tag}${classes.map((c) => `.${esc(c)}`).join('')}:has(${controlSel})`;
        // :has() also matches every ancestor of the same shape, so it must name exactly this one.
        if (document.querySelectorAll(byHas).length === 1 && document.querySelector(byHas) === node) return byHas;
        return pathOf(node);
    };

    const selectorOf = (el) => {
        const tag = el.tagName.toLowerCase();
        if (el.id && count(`#${esc(el.id)}`) === 1) return `#${esc(el.id)}`;
        const name = el.getAttribute('name');
        if (name) {
            const byName = `[name="${name.replace(/"/g, '\\"')}"]`;
            if (count(byName) === 1) return byName;
        }
        const classes = [...el.classList];
        if (classes.length > 0) {
            const byClass = `${tag}.${classes.map(esc).join('.')}`;
            if (count(byClass) === 1) return byClass;
        }
        return pathOf(el);
    };

    // The tab or section a control sits in, nearest first: a fieldset's legend, a labelled container
    // (section, [role=region] or [aria-labelledby]) by its labelled-by text or first heading, or the active tab.
    const ACTIVE_TAB = '.nav-tab-active, [role=tab][aria-selected=true], :is(ul, ol)[class*=tab] > li:is(.selected, .active, .current) > a[href="#"]';
    const LABELLED_CONTAINER = 'section, [role=region], [aria-labelledby]';
    const labelledByText = (node) => clean((node.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
        .map((id) => document.getElementById(id)?.textContent ?? '').join(' '));
    const sectionOf = (node) => {
        if (node.tagName === 'FIELDSET') {
            const legend = node.querySelector(':scope > legend');
            if (legend && clean(legend.textContent)) return clean(legend.textContent);
        }
        if (node.matches(LABELLED_CONTAINER)) {
            const byText = labelledByText(node);
            if (byText) return byText;
            const heading = node.querySelector('h1, h2, h3, h4, h5, h6');
            if (heading && clean(heading.textContent)) return clean(heading.textContent);
        }
        return null;
    };
    const tabOf = (el) => {
        for (let node = el.parentElement; node; node = node.parentElement) {
            const section = sectionOf(node);
            if (section) return section;
            const active = node.querySelector(ACTIVE_TAB);
            if (active && active !== el && clean(active.textContent)) return clean(active.textContent);
        }
        return null;
    };

    // The element a reader clicks for a control: the control itself, or the visible label of a hidden checkbox or radio.
    const shownAs = (el) => {
        if (visible(el)) return el;
        if (el.tagName !== 'INPUT' || !['checkbox', 'radio'].includes(el.type)) return null;
        const label = labelElementOf(el);
        return label && label.tagName === 'LABEL' && visible(label) ? label : null;
    };
    const labelSelectorOf = (label, el) => {
        if (label.htmlFor && count(`label[for="${esc(label.htmlFor)}"]`) === 1) return `label[for="${esc(label.htmlFor)}"]`;
        const byHas = `label:has(${selectorOf(el)})`;
        if (count(byHas) === 1 && document.querySelector(byHas) === label) return byHas;
        return pathOf(label);
    };

    if (target) return selectorOf(target);

    return [...document.querySelectorAll(controlSelector)].map((el) => [el, shownAs(el)]).filter(([, shown]) => shown).map(([el, shown]) => {
        const selector = shown === el ? selectorOf(el) : labelSelectorOf(shown, el);
        const entry = {
            label: labelOf(el),
            role: roleOf(el),
            selector,
            id: el.id || null,
            name: el.getAttribute('name') || null,
            tab: tabOf(el),
        };
        const row = rowOf(el, selector);
        if (row) entry.row = row;
        return entry;
    });
}
