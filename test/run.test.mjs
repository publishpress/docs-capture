import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { loadJob, saveSpec, slugFor, slugFromUrl, warmUp } from '../bin/run.mjs';

test('a file: spec URL is read and written to <out>/spec.json', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-test-'));
    writeFileSync(join(dir, 'style-images.steps.json'), JSON.stringify({ steps: [{ name: '01' }] }));
    const file = await saveSpec(pathToFileURL(join(dir, 'style-images.steps.json')).href, join(dir, 'out'));
    assert.equal(file, join(dir, 'out', 'spec.json'));
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { steps: [{ name: '01' }] });
});

test('other schemes and invalid JSON are refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-test-'));
    await assert.rejects(saveSpec('http://example.com/spec.json', dir), /https: or file:/);
    writeFileSync(join(dir, 'bad.json'), '{nope');
    await assert.rejects(saveSpec(pathToFileURL(join(dir, 'bad.json')).href, dir), /not valid JSON/);
});

test('the slug comes from the spec URL file name', () => {
    assert.equal(slugFromUrl('file:///x/style-gallery-images.steps.json'), 'style-gallery-images');
    assert.equal(slugFromUrl('https://jidocs.test/howto/12/spec.json?signature=abc'), 'spec');
});

test('the warm-up carries the login cookie through Playground\'s self-redirect', async () => {
    const hits = [];
    const server = createServer((req, res) => {
        hits.push(req.headers.cookie ?? '');
        if (!String(req.headers.cookie).includes('logged_in=1')) {
            res.writeHead(302, { location: '/wp-admin/', 'set-cookie': ['logged_in=1; path=/', 'auto=1; path=/'] }).end();
            return;
        }
        res.writeHead(200).end('dashboard');
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    try {
        await warmUp(`http://127.0.0.1:${server.address().port}`);
    } finally {
        server.close();
    }
    assert.deepEqual(hits, ['', 'logged_in=1; auto=1']);
});

test('the spec\'s own slug wins over the file name, and a bad slug is refused', () => {
    const url = 'file:///x/style-gallery-images.steps.json';
    assert.equal(slugFor({ slug: 'style-images' }, url), 'style-images');
    assert.equal(slugFor({}, url), 'style-gallery-images');
    assert.equal(slugFor({ slug: 'style-images' }, url, 'override'), 'override');
    assert.throws(() => slugFor({ slug: '../etc' }, url), /slug/);
});

function jobFile(content) {
    const dir = mkdtempSync(join(tmpdir(), 'job-test-'));
    writeFileSync(join(dir, 'job.json'), JSON.stringify(content));
    return { dir, url: pathToFileURL(join(dir, 'job.json')).href, setup: join(dir, 'setup'), out: join(dir, 'out') };
}

test('loadJob writes the setup file and demo content from a job', async () => {
    const setup = { seed: '.jidocs/seed.php', admin_pages: [] };
    const spec = { steps: [{ name: '01' }] };
    const job = jobFile({ setup, demo_content: '<?php // demo', spec });
    const result = await loadJob(job.url, job.setup, job.out);
    assert.equal(result.fromJob, true);
    assert.deepEqual(result.spec, spec);
    assert.deepEqual(JSON.parse(readFileSync(join(job.setup, '.jidocs', 'howto.json'), 'utf8')), setup);
    assert.equal(readFileSync(join(job.setup, '.jidocs', 'seed.php'), 'utf8'), '<?php // demo');
    assert.equal(readFileSync(join(job.setup, '.scribe', 'seed.php'), 'utf8'), '<?php // demo');
    assert.deepEqual(JSON.parse(readFileSync(join(job.out, 'spec.json'), 'utf8')), spec);
});

test('loadJob with a null spec writes no spec.json', async () => {
    const job = jobFile({ setup: { seed: '.jidocs/seed.php' }, demo_content: '<?php', spec: null });
    const result = await loadJob(job.url, job.setup, job.out);
    assert.equal(result.fromJob, true);
    assert.equal(result.spec, null);
    assert.equal(existsSync(join(job.out, 'spec.json')), false);
});

test('loadJob keeps a bare spec working', async () => {
    const spec = { steps: [{ name: '01' }] };
    const job = jobFile(spec);
    const result = await loadJob(job.url, job.setup, job.out);
    assert.equal(result.fromJob, false);
    assert.deepEqual(JSON.parse(readFileSync(join(job.out, 'spec.json'), 'utf8')), spec);
    assert.equal(existsSync(join(job.setup, '.jidocs')), false);
});

test('loadJob refuses a job whose setup is not an object', async () => {
    const job = jobFile({ setup: 'nope', demo_content: '<?php', spec: null });
    await assert.rejects(loadJob(job.url, job.setup, job.out), /The job's setup file is not valid JSON\./);
});
