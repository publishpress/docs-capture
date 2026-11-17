import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadConfig, loadSetupConfig, ConfigError } from '../lib/config.mjs';

const fixture = readFileSync(new URL('./fixtures/howto.json', import.meta.url), 'utf8');

function withChange(change) {
    const data = JSON.parse(fixture);
    change(data);
    return JSON.stringify(data);
}

function errorsFor(json) {
    try {
        loadConfig(json);
    } catch (error) {
        assert.ok(error instanceof ConfigError, `expected ConfigError, got ${error}`);
        return error.messages;
    }
    assert.fail('expected loadConfig to throw');
}

test('the fixture loads into camelCase config', () => {
    const config = loadConfig(fixture);

    assert.deepEqual(config, {
        mainFile: 'ml-slider-lightbox.php',
        slug: 'ml-slider-lightbox',
        requiresPlugins: ['ml-slider'],
        seed: '.jidocs/seed.php',
        adminPages: [
            {
                name: 'Gallery editor',
                path: 'admin.php?page=ml-gallery-editor&id={{gallery.basic}}',
                waitFor: '.ml-gallery-sidebar-panel',
                actions: [{ click: '.ml-gallery-add-images' }],
            },
            {
                name: 'Lightbox settings',
                path: 'admin.php?page=metaslider-lightbox&tab=behavior',
                waitFor: '#wpbody-content form',
            },
        ],
        frontPages: [],
        guidesPath: 'docs/public/guides',
        specsPath: 'docs/guides-src',
        styleGuide: 'docs/STYLE.md',
        build: 'composer install --no-dev',
    });
});

test('a missing plugin.main_file is named', () => {
    const messages = errorsFor(withChange((d) => delete d.plugin.main_file));
    assert.ok(messages.includes('plugin.main_file is required'), messages.join('; '));
});

test('a missing plugin object names plugin.main_file', () => {
    const messages = errorsFor(withChange((d) => delete d.plugin));
    assert.ok(messages.includes('plugin.main_file is required'), messages.join('; '));
});

test('an empty admin_pages is named', () => {
    const messages = errorsFor(withChange((d) => (d.admin_pages = [])));
    assert.ok(messages.some((m) => m.startsWith('admin_pages ')), messages.join('; '));
});

test('an admin page without wait_for names its index', () => {
    const messages = errorsFor(withChange((d) => delete d.admin_pages[1].wait_for));
    assert.ok(messages.includes('admin_pages[1].wait_for is required'), messages.join('; '));
});

test('a non-string seed is named', () => {
    const messages = errorsFor(withChange((d) => (d.seed = 12)));
    assert.ok(messages.includes('seed must be a string'), messages.join('; '));
});

test('every problem is reported at once', () => {
    const messages = errorsFor(withChange((d) => {
        delete d.plugin.main_file;
        d.seed = 12;
        d.admin_pages = [];
    }));
    assert.equal(messages.length, 3, messages.join('; '));
});

test('invalid JSON is a ConfigError', () => {
    const messages = errorsFor('{not json');
    assert.equal(messages.length, 1);
    assert.match(messages[0], /^howto\.json is not valid JSON/);
});

test('requires_plugins defaults to an empty list and build is optional', () => {
    const config = loadConfig(withChange((d) => {
        delete d.requires_plugins;
        delete d.build;
    }));
    assert.deepEqual(config.requiresPlugins, []);
    assert.equal('build' in config, false);
});

test('requires_plugins must be a list of strings', () => {
    const messages = errorsFor(withChange((d) => (d.requires_plugins = ['ml-slider', 3])));
    assert.ok(messages.includes('requires_plugins must be a list of strings'), messages.join('; '));
});

test('plugin.slug defaults to the main file name without .php', () => {
    const config = loadConfig(withChange((d) => {
        delete d.plugin.slug;
        d.plugin.main_file = 'my-plugin.php';
    }));
    assert.equal(config.slug, 'my-plugin');
});

test('a plugin.slug that is not a folder name is named', () => {
    for (const bad of ['../x', 'My Plugin', 'a/b', '', 7]) {
        const messages = errorsFor(withChange((d) => { d.plugin.slug = bad; }));
        assert.ok(messages.some((m) => m.startsWith('plugin.slug')), `${JSON.stringify(bad)}: ${messages.join('; ')}`);
    }
});

test('a main file whose name is not a folder name asks for plugin.slug', () => {
    const messages = errorsFor(withChange((d) => {
        delete d.plugin.slug;
        d.plugin.main_file = 'My Plugin.php';
    }));
    assert.ok(messages.some((m) => m.startsWith('plugin.slug')), messages.join('; '));
});

test('front_pages are optional and read like admin_pages', () => {
    assert.deepEqual(loadConfig(withChange(() => {})).frontPages, []);
    const config = loadConfig(withChange((d) => {
        d.front_pages = [{ name: 'Gallery page', path: '/?page_id={{page.gallery}}', wait_for: '.gallery', actions: [{ click: '.gallery a' }] }];
    }));
    assert.deepEqual(config.frontPages, [{ name: 'Gallery page', path: '/?page_id={{page.gallery}}', waitFor: '.gallery', actions: [{ click: '.gallery a' }] }]);
});

test('a front page must be a site path outside wp-admin', () => {
    assert.deepEqual(errorsFor(withChange((d) => {
        d.front_pages = [
            { name: 'A', path: 'admin.php?page=x', wait_for: 'body' },
            { name: 'B', path: '/wp-admin/admin.php?page=x', wait_for: 'body' },
            { name: 'C', path: '/sample-page/' },
        ];
    })), [
        'front_pages[2].wait_for is required',
        'front_pages[0].path must be a site path starting with / (not /wp-admin/)',
        'front_pages[1].path must be a site path starting with / (not /wp-admin/)',
    ]);
    assert.deepEqual(errorsFor(withChange((d) => (d.front_pages = { a: 1 }))), ['front_pages must be a list']);
});

test('loadSetupConfig reads .jidocs/, or .scribe/ when only the old folder exists', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const fixture = readFileSync(new URL('./fixtures/howto.json', import.meta.url), 'utf8');

    const legacy = mkdtempSync(join(tmpdir(), 'setup-test-'));
    mkdirSync(join(legacy, '.scribe'));
    writeFileSync(join(legacy, '.scribe', 'howto.json'), fixture);
    assert.equal(loadSetupConfig(legacy).slug, loadConfig(fixture).slug);

    const both = mkdtempSync(join(tmpdir(), 'setup-test-'));
    mkdirSync(join(both, '.scribe'));
    mkdirSync(join(both, '.jidocs'));
    writeFileSync(join(both, '.scribe', 'howto.json'), '{}');
    writeFileSync(join(both, '.jidocs', 'howto.json'), fixture);
    assert.equal(loadSetupConfig(both).slug, loadConfig(fixture).slug);
});
