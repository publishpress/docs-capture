import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadConfig } from '../lib/config.mjs';
import { buildBlueprint } from '../lib/blueprint.mjs';

const config = loadConfig(readFileSync(new URL('./fixtures/howto.json', import.meta.url), 'utf8'));

test('blueprint pins PHP 8.3 and the latest WordPress', () => {
    const blueprint = buildBlueprint(config);
    assert.deepEqual(blueprint.preferredVersions, { php: '8.3', wp: 'latest' });
});

test('steps run login, required plugins, activation, seed, then setup commands', () => {
    const blueprint = buildBlueprint(
        { ...config, requiresPlugins: ['ml-slider', 'woocommerce'] },
        { setup: ['wp option update blogname Demo', 'wp rewrite flush'] },
    );
    const steps = blueprint.steps;

    assert.deepEqual(steps.map((s) => s.step), [
        'login', 'installPlugin', 'installPlugin', 'activatePlugin', 'runPHP', 'wp-cli', 'wp-cli',
    ]);
    assert.equal(steps[0].username, 'admin');
    assert.deepEqual(steps[1].pluginData, { resource: 'wordpress.org/plugins', slug: 'ml-slider' });
    assert.deepEqual(steps[2].pluginData, { resource: 'wordpress.org/plugins', slug: 'woocommerce' });
    assert.equal(steps[3].pluginPath, 'ml-slider-lightbox/ml-slider-lightbox.php');
    assert.match(steps[4].code, /require '\/scribe-setup\/\.scribe\/seed\.php'/);
    assert.match(steps[4].code, /\/scribe-out\/refs\.json/);
    assert.match(steps[4].code, /\/scribe-out\/seed\.log/);
    assert.equal(steps[5].command, 'wp option update blogname Demo');
    assert.equal(steps[6].command, 'wp rewrite flush');
});

test('no required plugins and no setup gives three steps', () => {
    const blueprint = buildBlueprint({ ...config, requiresPlugins: [] });
    assert.deepEqual(blueprint.steps.map((s) => s.step), ['login', 'activatePlugin', 'runPHP']);
});

test('the plugin is activated under the config\'s slug, not the checkout folder', () => {
    const blueprint = buildBlueprint({ ...config, slug: 'my-plugin' });
    assert.equal(blueprint.steps.find((s) => s.step === 'activatePlugin').pluginPath, 'my-plugin/ml-slider-lightbox.php');
});
