/**
 * Reads a plugin's `.jidocs/howto.json` (snake_case keys) into a camelCase Config.
 * Jidocs's PHP HowtoConfig mirrors these rules and messages, so keep them plain and name the key.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The setup folder's name. Repositories set up before the rename still have `.scribe/`, which is read when `.jidocs/` is missing. */
export const SETUP_FOLDER = '.jidocs';
export const LEGACY_SETUP_FOLDER = '.scribe';

/**
 * Reads `<setup>/.jidocs/howto.json`, or `<setup>/.scribe/howto.json` when only the old folder exists.
 * @param {string} setup
 * @returns {Config}
 */
export function loadSetupConfig(setup) {
    const current = join(setup, SETUP_FOLDER, 'howto.json');
    const legacy = join(setup, LEGACY_SETUP_FOLDER, 'howto.json');
    return loadConfig(readFileSync(existsSync(current) || !existsSync(legacy) ? current : legacy, 'utf8'));
}

export class ConfigError extends Error {
    /** @param {string[]} messages */
    constructor(messages) {
        super(`Invalid .jidocs/howto.json: ${messages.join('; ')}`);
        this.name = 'ConfigError';
        this.messages = messages;
    }
}

const isString = (value) => typeof value === 'string';
const SLUG = /^[a-z0-9_-]+$/;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @typedef {{mainFile: string, slug: string, requiresPlugins: string[], seed: string,
 *   adminPages: {name: string, path: string, waitFor: string, actions?: object[]}[],
 *   frontPages: {name: string, path: string, waitFor: string, actions?: object[]}[],
 *   guidesPath: string, specsPath: string, styleGuide: string, build?: string}} Config
 */

/**
 * @param {string} json
 * @returns {Config}
 */
export function loadConfig(json) {
    let data;
    try {
        data = JSON.parse(json);
    } catch (error) {
        throw new ConfigError([`howto.json is not valid JSON: ${error.message}`]);
    }
    if (!isObject(data)) {
        throw new ConfigError(['howto.json must be a JSON object']);
    }

    const messages = [];
    const requireString = (value, key) => {
        if (value === undefined || value === null || value === '') {
            messages.push(`${key} is required`);
        } else if (!isString(value)) {
            messages.push(`${key} must be a string`);
        }
        return value;
    };

    const plugin = isObject(data.plugin) ? data.plugin : {};
    const mainFile = requireString(plugin.main_file, 'plugin.main_file');
    // The plugin's folder under wp-content/plugins, so a CI checkout folder's name never matters.
    let slug = plugin.slug;
    if (slug === undefined) {
        slug = isString(mainFile) ? mainFile.split('/').pop().replace(/\.php$/i, '') : undefined;
        if (slug !== undefined && !SLUG.test(slug)) {
            messages.push(`plugin.slug is required when plugin.main_file's name ("${slug}") is not a folder name (a-z, 0-9, - and _)`);
        }
    } else if (!isString(slug) || !SLUG.test(slug)) {
        messages.push('plugin.slug must be a folder name (a-z, 0-9, - and _)');
    }
    const seed = requireString(data.seed, 'seed');
    const guidesPath = requireString(data.guides_path, 'guides_path');
    const specsPath = requireString(data.specs_path, 'specs_path');
    const styleGuide = requireString(data.style_guide, 'style_guide');

    const requiresPlugins = data.requires_plugins ?? [];
    if (!Array.isArray(requiresPlugins) || !requiresPlugins.every((slug) => isString(slug) && slug !== '')) {
        messages.push('requires_plugins must be a list of strings');
    }

    if (data.build !== undefined && !isString(data.build)) {
        messages.push('build must be a string');
    }

    const readPages = (pages, field) => {
        const out = [];
        pages.forEach((page, index) => {
            const key = `${field}[${index}]`;
            if (!isObject(page)) {
                messages.push(`${key} must be an object`);
                return;
            }
            const entry = {
                name: requireString(page.name, `${key}.name`),
                path: requireString(page.path, `${key}.path`),
                waitFor: requireString(page.wait_for, `${key}.wait_for`),
            };
            if (page.actions !== undefined) {
                if (Array.isArray(page.actions)) {
                    entry.actions = page.actions;
                } else {
                    messages.push(`${key}.actions must be a list`);
                }
            }
            out.push(entry);
        });
        return out;
    };

    let adminPages = [];
    if (!Array.isArray(data.admin_pages) || data.admin_pages.length === 0) {
        messages.push('admin_pages must list at least one page');
    } else {
        adminPages = readPages(data.admin_pages, 'admin_pages');
    }

    // Front-end pages that show the plugin's work, and the actions that reach a state worth showing.
    let frontPages = [];
    if (data.front_pages !== undefined) {
        if (!Array.isArray(data.front_pages)) {
            messages.push('front_pages must be a list');
        } else {
            frontPages = readPages(data.front_pages, 'front_pages');
            frontPages.forEach((page, index) => {
                if (isString(page.path) && (!page.path.startsWith('/') || page.path.startsWith('/wp-admin/'))) {
                    messages.push(`front_pages[${index}].path must be a site path starting with / (not /wp-admin/)`);
                }
            });
        }
    }

    if (messages.length > 0) {
        throw new ConfigError(messages);
    }

    const config = { mainFile, slug, requiresPlugins, seed, adminPages, frontPages, guidesPath, specsPath, styleGuide };
    if (data.build !== undefined) {
        config.build = data.build;
    }
    return config;
}
