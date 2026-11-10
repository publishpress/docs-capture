import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BootError, readRefs } from '../bin/boot.mjs';

test('refs.json is read as a JSON object', () => {
    const dir = mkdtempSync(join(tmpdir(), 'boot-test-'));
    writeFileSync(join(dir, 'refs.json'), '{"gallery.basic":10}');
    assert.deepEqual(readRefs(join(dir, 'refs.json')), { 'gallery.basic': 10 });
});

test('a missing or invalid refs.json is a BootError naming refs.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'boot-test-'));
    assert.throws(() => readRefs(join(dir, 'refs.json')), (e) => e instanceof BootError && /refs\.json/.test(e.message));
    writeFileSync(join(dir, 'refs.json'), '{nope');
    assert.throws(() => readRefs(join(dir, 'refs.json')), (e) => e instanceof BootError && /refs\.json is not valid JSON/.test(e.message));
    writeFileSync(join(dir, 'refs.json'), '[1]');
    assert.throws(() => readRefs(join(dir, 'refs.json')), (e) => e instanceof BootError && /refs\.json/.test(e.message));
});
