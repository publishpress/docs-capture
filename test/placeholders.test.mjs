import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, resolveDeep, UnknownPlaceholder } from '../lib/placeholders.mjs';

test('a known placeholder is replaced', () => {
    assert.equal(resolve('id={{gallery.basic}}', { 'gallery.basic': 12 }), 'id=12');
});

test('several placeholders in one string are replaced', () => {
    const refs = { 'gallery.basic': 12, 'gallery.videos': 15 };
    assert.equal(resolve('{{gallery.basic}},{{gallery.videos}}', refs), '12,15');
});

test('an unknown placeholder throws naming it', () => {
    assert.throws(
        () => resolve('id={{gallery.x}}', { 'gallery.basic': 12 }),
        (error) => error instanceof UnknownPlaceholder && error.name === 'gallery.x' && /gallery\.x/.test(error.message),
    );
});

test('text without braces is returned unchanged', () => {
    assert.equal(resolve('admin.php?page=x', {}), 'admin.php?page=x');
});

test('resolveDeep replaces strings in nested values and leaves the rest', () => {
    const input = { path: 'p={{a}}', n: 3, list: ['{{a}}', true, null, { deep: 'x{{a}}' }] };
    assert.deepEqual(resolveDeep(input, { a: 7 }), { path: 'p=7', n: 3, list: ['7', true, null, { deep: 'x7' }] });
    assert.equal(input.path, 'p={{a}}');
});
