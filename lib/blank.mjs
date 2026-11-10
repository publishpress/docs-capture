/**
 * Blank-screenshot check. A PNG counts as blank when at least 98% of the sampled pixels
 * (every 4th) are within 8 of the most common colour on every channel: an empty panel,
 * a white page that never rendered, a clip of an element with nothing in it.
 */
import { PNG } from 'pngjs';

const STRIDE = 4;
const TOLERANCE = 8;
const SHARE = 0.98;

/**
 * @param {Buffer} png
 * @returns {boolean}
 */
export function isBlank(png) {
    const { data, width, height } = PNG.sync.read(png);
    const pixels = width * height;
    if (pixels === 0) return true;

    const counts = new Map();
    let sampled = 0;
    for (let p = 0; p < pixels; p += STRIDE) {
        const i = p * 4;
        const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        counts.set(key, (counts.get(key) ?? 0) + 1);
        sampled++;
    }

    let common = 0;
    let best = -1;
    for (const [key, count] of counts) {
        if (count > best) {
            best = count;
            common = key;
        }
    }
    const [r, g, b] = [(common >> 16) & 255, (common >> 8) & 255, common & 255];

    let near = 0;
    for (let p = 0; p < pixels; p += STRIDE) {
        const i = p * 4;
        if (Math.abs(data[i] - r) <= TOLERANCE
            && Math.abs(data[i + 1] - g) <= TOLERANCE
            && Math.abs(data[i + 2] - b) <= TOLERANCE) {
            near++;
        }
    }
    return near / sampled >= SHARE;
}
