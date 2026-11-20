import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CAPTURE = fileURLToPath(new URL('../bin/capture.mjs', import.meta.url));
const SITE = fileURLToPath(new URL('./fixtures/site/', import.meta.url));

function serve() {
    const server = createServer((req, res) => {
        const file = join(SITE, new URL(req.url, 'http://x').pathname);
        if (!file.startsWith(SITE) || !existsSync(file)) {
            res.writeHead(404).end('not found');
            return;
        }
        res.writeHead(200, { 'content-type': 'text/html' }).end(readFileSync(file));
    });
    return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

test('capture records each step, keeps going past a failure, and rejects blank shots', async () => {
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    const dir = mkdtempSync(join(tmpdir(), 'capture-test-'));
    const spec = {
        viewport: { width: 800, height: 600 },
        steps: [
            {
                name: '01-settings',
                goto: '/capture.html?ref={{demo.id}}',
                waitFor: '#ready',
                actions: [{ click: '#toggle' }],
                highlight: '#filter',
                clip: '#ready',
            },
            { name: '02-missing', goto: '/capture.html', waitFor: '#not-there' },
            { name: '03-empty', goto: '/capture.html', waitFor: '#ready', clip: '#empty' },
            // waitFor names a control the actions reveal: on the page before, visible after.
            { name: '04-revealed', goto: '/capture.html', waitFor: '#more', actions: [{ click: '#toggle' }], clip: '#ready' },
        ],
    };
    writeFileSync(join(dir, 'spec.json'), JSON.stringify(spec));
    writeFileSync(join(dir, 'refs.json'), JSON.stringify({ 'demo.id': 7 }));
    const out = join(dir, 'out');

    try {
        await run(process.execPath, [CAPTURE,
            '--spec', join(dir, 'spec.json'), '--refs', join(dir, 'refs.json'),
            '--base', base, '--out', out, '--slug', 'demo', '--timeout', '2000']);
    } finally {
        server.close();
    }

    const { steps } = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8'));
    assert.deepEqual(steps.map((s) => [s.name, s.ok]),
        [['01-settings', true], ['02-missing', false], ['03-empty', false], ['04-revealed', true]]);
    assert.equal(steps[0].error, undefined);
    assert.ok(existsSync(join(out, 'images', 'demo-01-settings.png')));

    assert.match(steps[1].error, /#not-there/);
    assert.match(steps[1].html, /^<body/);
    assert.ok(steps[1].html.includes('id="ready"'));

    assert.equal(steps[2].error, 'screenshot looks blank');
    assert.ok(!existsSync(join(out, 'images', 'demo-03-empty.png')));
});

test('an unknown placeholder fails every step before any page is opened', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'capture-test-'));
    writeFileSync(join(dir, 'spec.json'), JSON.stringify({
        steps: [{ name: '01-a', goto: '/x?id={{nope}}' }, { name: '02-b', goto: '/y' }],
    }));
    writeFileSync(join(dir, 'refs.json'), '{}');
    const out = join(dir, 'out');
    await run(process.execPath, [CAPTURE,
        '--spec', join(dir, 'spec.json'), '--refs', join(dir, 'refs.json'),
        '--base', 'http://127.0.0.1:9', '--out', out, '--slug', 'demo']);
    const { steps } = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8'));
    assert.deepEqual(steps.map((s) => s.ok), [false, false]);
    for (const step of steps) assert.match(step.error, /\{\{nope\}\}/);
});

test('a spec without a steps list still writes results.json, with the error', async () => {
    const { capture } = await import('../bin/capture.mjs');
    const out = mkdtempSync(join(tmpdir(), 'capture-test-'));
    const results = await capture({ spec: { video: {} }, refs: {}, base: 'http://127.0.0.1:9', out, slug: 'demo' });
    const written = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8'));
    assert.deepEqual(written, results);
    assert.deepEqual(written.steps, []);
    assert.match(written.error, /steps/);
});

test('a browser that will not start still writes results.json, every step failed', async () => {
    const { capture } = await import('../bin/capture.mjs');
    const spec = { steps: [{ name: '01-a', goto: '/a' }, { name: '02-b', goto: '/b' }] };
    for (const launch of [
        async () => { throw new Error('no chromium here'); },
        async () => ({ newContext: async () => { throw new Error('no chromium here'); }, close: async () => {} }),
    ]) {
        const out = mkdtempSync(join(tmpdir(), 'capture-test-'));
        await capture({ spec, refs: {}, base: 'http://127.0.0.1:9', out, slug: 'demo', launch });
        const written = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8'));
        assert.deepEqual(written.steps.map((s) => [s.name, s.ok]), [['01-a', false], ['02-b', false]]);
        for (const step of written.steps) assert.match(step.error, /no chromium here/);
    }
});

test('a sign-up popup is closed before the shot, and one that will not close fails the step', async () => {
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    const dir = mkdtempSync(join(tmpdir(), 'capture-popup-'));
    const spec = {
        viewport: { width: 800, height: 600 },
        steps: [
            { name: '01-closed', goto: '/popup.html', waitFor: '#ready', clip: '#ready' },
            { name: '02-stuck', goto: '/popup.html?stuck', waitFor: '#ready', clip: '#ready' },
        ],
    };
    writeFileSync(join(dir, 'spec.json'), JSON.stringify(spec));
    writeFileSync(join(dir, 'refs.json'), '{}');
    const out = join(dir, 'out');
    try {
        await run(process.execPath, [CAPTURE, '--spec', join(dir, 'spec.json'), '--refs', join(dir, 'refs.json'),
            '--base', base, '--out', out, '--slug', 'popup', '--timeout', '2000']);
    } catch {
        // A failed step makes a non-zero exit; results.json is what counts.
    } finally {
        server.close();
    }
    const { steps } = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8'));
    assert.equal(steps[0].ok, true, steps[0].error);
    assert.equal(steps[1].ok, false);
    assert.equal(steps[1].error, 'A popup covers the page: #stuck');
});
