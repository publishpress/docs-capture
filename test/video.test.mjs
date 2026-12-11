import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordVideo } from '../bin/video.mjs';

test('video navigations wait for DOM content and trim only recorded loading time', async () => {
    const calls = { gotos: [], selectors: [], ffmpeg: [], timeout: null, navigationTimeout: null };
    let elapsedMs = 0;
    mock.method(performance, 'now', () => elapsedMs);
    const page = {
        setDefaultTimeout: (ms) => { calls.timeout = ms; },
        setDefaultNavigationTimeout: (ms) => { calls.navigationTimeout = ms; },
        goto: async (url, options) => {
            calls.gotos.push({ url, options });
            if (calls.gotos.length === 1) elapsedMs += 800;
        },
        waitForSelector: async (selector, options) => { calls.selectors.push({ selector, options }); },
        evaluate: async () => null,
        waitForTimeout: async () => {},
        video: () => ({ path: async () => 'recording.webm' }),
    };
    const context = {
        addInitScript: async () => {},
        newPage: async () => { elapsedMs += 5000; return page; },
        close: async () => {},
    };
    const browser = {
        newContext: async () => context,
        close: async () => {},
    };
    const out = mkdtempSync(join(tmpdir(), 'docs-capture-video-test-'));
    try {
        await recordVideo({
            spec: { video: {
                goto: '/wp-admin/admin.php?page=metaslider', waitFor: '#app-ready',
                actions: [{ goto: '/wp-admin/admin.php?page=metaslider&view=edit', waitFor: '#react-ready' }],
            } },
            refs: {}, base: 'http://example.test', out, slug: 'demo', timeout: 15000,
            launch: async () => browser, runFfmpeg: (_, args) => { calls.ffmpeg.push(args); },
        });
    } finally {
        mock.restoreAll();
        rmSync(out, { recursive: true, force: true });
    }

    assert.equal(calls.timeout, 10000);
    assert.equal(calls.navigationTimeout, 60000);
    assert.deepEqual(calls.gotos, [
        { url: 'http://example.test/wp-admin/admin.php?page=metaslider', options: { waitUntil: 'domcontentloaded' } },
        { url: 'http://example.test/wp-admin/admin.php?page=metaslider&view=edit', options: { waitUntil: 'domcontentloaded' } },
    ]);
    assert.deepEqual(calls.selectors, [
        { selector: '#app-ready', options: { state: 'visible', timeout: 10000 } },
        { selector: '#react-ready', options: { state: 'visible', timeout: 10000 } },
    ]);
    const conversion = calls.ffmpeg.find((args) => args.includes('libx264'));
    const leadIn = Number(conversion[conversion.indexOf('-ss') + 1]);
    assert.equal(leadIn, 0.5, 'Page creation time must not be trimmed from the recording');
});
