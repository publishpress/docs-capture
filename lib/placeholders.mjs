/**
 * `{{name}}` placeholders, resolved from the seed's references (refs.json).
 * An unknown name is an error, never left in place.
 */

export class UnknownPlaceholder extends Error {
    /** @param {string} placeholder */
    constructor(placeholder) {
        super(`Unknown placeholder {{${placeholder}}}: the seed did not return "${placeholder}"`);
        // `.name` carries the placeholder's name, so callers can report which one is missing.
        this.name = placeholder;
    }
}

const PLACEHOLDER = /\{\{([a-z0-9_.]+)\}\}/g;

/**
 * @param {string} value
 * @param {Record<string, string|number>} refs
 * @returns {string}
 */
export function resolve(value, refs) {
    return value.replace(PLACEHOLDER, (_, name) => {
        if (!Object.hasOwn(refs, name)) {
            throw new UnknownPlaceholder(name);
        }
        return String(refs[name]);
    });
}

/**
 * Applies `resolve` to every string in a JSON value, returning a copy.
 * @template T
 * @param {T} value
 * @param {Record<string, string|number>} refs
 * @returns {T}
 */
export function resolveDeep(value, refs) {
    if (typeof value === 'string') {
        return resolve(value, refs);
    }
    if (Array.isArray(value)) {
        return value.map((item) => resolveDeep(item, refs));
    }
    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveDeep(item, refs)]));
    }
    return value;
}
