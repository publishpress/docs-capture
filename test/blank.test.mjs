import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { isBlank } from '../lib/blank.mjs';

function png(width, height, paint) {
    const image = new PNG({ width, height });
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const [r, g, b] = paint(x, y);
            const i = (y * width + x) * 4;
            image.data[i] = r;
            image.data[i + 1] = g;
            image.data[i + 2] = b;
            image.data[i + 3] = 255;
        }
    }
    return PNG.sync.write(image);
}

test('a uniform image is blank', () => {
    assert.equal(isBlank(png(200, 200, () => [240, 240, 240])), true);
});

test('a little noise within 8 of the main colour is still blank', () => {
    assert.equal(isBlank(png(200, 200, (x, y) => [250 - ((x + y) % 7), 250, 250])), true);
});

test('a 40x40 contrasting square makes it not blank', () => {
    const square = (x, y) => x >= 80 && x < 120 && y >= 80 && y < 120;
    assert.equal(isBlank(png(200, 200, (x, y) => (square(x, y) ? [20, 20, 20] : [240, 240, 240]))), false);
});
