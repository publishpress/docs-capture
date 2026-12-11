#!/usr/bin/env node
/**
 * Walkthrough video for a how-to, from the capture spec's `video` block. Ported from Gallery's
 * docs/scripts/video.mjs: drives Chromium with a visible synthetic cursor and captions,
 * records WebM, then ffmpeg writes <out>/video/<name>.mp4 and <name>.poster.jpg.
 *
 *   node bin/video.mjs --spec <file> --refs <file> --base <url> --out <dir> --slug <slug>
 *
 * video: {name?, goto, waitFor?, frameSelector?, actions: [{click|type|set|select|hover|scrollTo|key|wait|goto, value?, frame?, label?}]}
 * No `video.actions` → nothing to do (exit 0). `name` defaults to the slug.
 *
 * Don't put a form-submit save before a later click: headless Chromium stops producing
 * animation frames on that page once the save round-trips, and every later click then hangs
 * on Playwright's stability check. Show the setting and the result; leave saving to the prose.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { HIDE_FRONT_ADMIN_BAR_JS, launchBrowser } from '../lib/browser.mjs';
import { resolveDeep } from '../lib/placeholders.mjs';
import { runAction } from '../lib/actions.mjs';
import { DEFAULT_VIEWPORT, WAIT_FOR_MS, gotoBase, loadImages } from './capture.mjs';
import ffmpegStatic from 'ffmpeg-static';

// ffmpeg-static ships a static build (libx264 included), so no runner needs apt-get for it.
const FFMPEG = ffmpegStatic || 'ffmpeg';

const PAUSE_MS = 600;
const VIDEO_ACTION_TIMEOUT_MS = 10000;
const VIDEO_NAVIGATION_TIMEOUT_MS = 60000;
const VIDEO_IMAGE_WAIT_MS = 1500;

// Cursor and caption overlay in the top document, positioned by coordinates so it stays
// visible over an iframe.
const CURSOR_JS = `(() => {
  if (window.__mlCursor) return;
  if (window.top !== window) return;
  const mk = (css) => { const d = document.createElement('div'); d.style.cssText = css; return d; };
  const dot = mk('position:fixed;left:-100px;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;z-index:2147483647;pointer-events:none;background:rgba(0,0,0,.35);border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)');
  dot.id = '__ml_cursor';
  const cap = mk('position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;pointer-events:none;background:rgba(17,17,17,.9);color:#fff;font:600 15px/1.35 -apple-system,Segoe UI,Roboto,sans-serif;padding:9px 15px;border-radius:6px;opacity:0;transition:opacity .2s ease;max-width:72%');
  const add = () => { document.body.appendChild(dot); document.body.appendChild(cap); };
  if (document.body) add(); else addEventListener('DOMContentLoaded', add);
  window.__mlCursor = {
    move(x, y) { dot.style.left = x + 'px'; dot.style.top = y + 'px'; },
    click() {
      dot.animate([{transform:'scale(1)'},{transform:'scale(.6)'},{transform:'scale(1)'}], {duration:200});
      const r = mk('position:fixed;left:'+dot.style.left+';top:'+dot.style.top+';width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;z-index:2147483646;pointer-events:none;border:2px solid rgba(0,120,255,.85)');
      document.body.appendChild(r);
      r.animate([{transform:'scale(1)',opacity:1},{transform:'scale(2.6)',opacity:0}], {duration:420});
      setTimeout(() => r.remove(), 440);
    },
    caption(t) { cap.textContent = t || ''; cap.style.opacity = t ? '1' : '0'; }
  };
})();`;

async function glideTo(page, x, y, steps = 14) {
    const [sx, sy] = await page.evaluate(() => {
        const dot = document.getElementById('__ml_cursor');
        return dot ? [parseFloat(dot.style.left) || 0, parseFloat(dot.style.top) || 0] : [0, 0];
    }).catch(() => [0, 0]);
    for (let i = 1; i <= steps; i++) {
        const px = sx + (x - sx) * (i / steps);
        const py = sy + (y - sy) * (i / steps);
        await page.evaluate(([cx, cy]) => window.__mlCursor && window.__mlCursor.move(cx, cy), [px, py]);
        await page.waitForTimeout(16);
    }
}

/** One beat on camera: caption, glide the cursor to the target, act, pause. */
async function perform(page, action, { frameSelector, baseUrl, timeout }) {
    const verb = ['click', 'type', 'set', 'select', 'hover', 'scrollTo', 'key', 'wait', 'goto'].find((v) => v in action);
    console.log(`  · ${verb ?? '?'} ${verb ? String(action[verb]) : JSON.stringify(action)}${action.frame ? ' [in frame]' : ''}`);
    // The page may still be navigating after a goto; a missing caption must not abort the take.
    await page.evaluate((t) => window.__mlCursor && window.__mlCursor.caption(t), action.label || '').catch(() => {});

    if (verb && !['wait', 'key', 'goto'].includes(verb)) {
        const selector = action[verb];
        const locator = (action.frame
            ? page.frameLocator(typeof action.frame === 'string' ? action.frame : frameSelector).locator(selector)
            : page.locator(selector)).first();
        // Scroll first, or the cursor glides to a box Playwright is about to move.
        await locator.scrollIntoViewIfNeeded({ timeout }).catch(() => {});
        // boundingBox() includes any iframe offset, the same space as the fixed cursor.
        const box = await locator.boundingBox({ timeout }).catch(() => null);
        if (box) await glideTo(page, box.x + box.width / 2, box.y + box.height / 2);
        if (verb === 'click') await page.evaluate(() => window.__mlCursor && window.__mlCursor.click());
    }

    await runAction(page, action, { frameSelector, baseUrl, waitUntil: 'domcontentloaded', timeout });
    if (verb === 'goto') await loadImages(page, VIDEO_IMAGE_WAIT_MS);
    if (verb !== 'wait') await page.waitForTimeout(PAUSE_MS);
}

/** Wait for parsed markup, then for the screen's named control when it renders later. */
async function openVideoPage(page, url, waitFor, actionTimeout) {
    page.setDefaultTimeout(actionTimeout);
    page.setDefaultNavigationTimeout(VIDEO_NAVIGATION_TIMEOUT_MS);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    if (waitFor) {
        await page.waitForSelector(waitFor, { state: 'visible', timeout: actionTimeout });
    }
    await loadImages(page, VIDEO_IMAGE_WAIT_MS);
    await page.waitForTimeout(500);
}

/**
 * @param {{spec: object, refs: Record<string, string|number>, base?: string, out: string, slug: string,
 *   timeout?: number, launch?: typeof launchBrowser, runFfmpeg?: typeof execFileSync}} options
 * @returns {Promise<{name: string, mp4: string, poster: string}|null>} null when the spec has no video.
 */
export async function recordVideo({ spec, refs, base, out, slug, timeout = WAIT_FOR_MS,
    launch = launchBrowser, runFfmpeg = execFileSync }) {
    if (!spec.video || !Array.isArray(spec.video.actions) || spec.video.actions.length === 0) {
        return null;
    }
    const resolved = resolveDeep(spec, refs);
    const video = resolved.video;
    const baseUrl = gotoBase(base, resolved);
    try {
        runFfmpeg(FFMPEG, ['-version'], { stdio: 'ignore' });
    } catch {
        throw new Error(`ffmpeg not found (${FFMPEG})`);
    }

    const viewport = resolved.viewport || DEFAULT_VIEWPORT;
    const actionTimeout = Math.min(timeout, VIDEO_ACTION_TIMEOUT_MS);
    const frameSelector = video.frameSelector || resolved.frameSelector || 'iframe';
    const name = video.name || slug;
    const videoDir = join(out, 'video');
    mkdirSync(videoDir, { recursive: true });
    const work = mkdtempSync(join(tmpdir(), 'docs-capture-video-'));

    const browser = await launch();
    let webm;
    let leadInSeconds;
    try {
        // 1x keeps the video small; stills stay 2x in capture.
        const context = await browser.newContext({ viewport, deviceScaleFactor: 1, recordVideo: { dir: work, size: viewport } });
        await context.addInitScript(CURSOR_JS);
        await context.addInitScript(HIDE_FRONT_ADMIN_BAR_JS);
        const page = await context.newPage();
        const recordingStartedAt = performance.now();
        await openVideoPage(page, new URL(video.goto, baseUrl).href, video.waitFor, actionTimeout);
        // Playwright records navigation before the screen is ready; keep a short lead-in before the first action.
        leadInSeconds = Math.max(0, (performance.now() - recordingStartedAt - 300) / 1000);

        for (const action of video.actions) {
            await perform(page, action, { frameSelector, baseUrl, timeout: actionTimeout });
        }
        await page.waitForTimeout(PAUSE_MS);

        const pageVideo = page.video();
        await context.close();
        webm = await pageVideo.path();
    } finally {
        await browser.close();
    }

    const mp4 = join(videoDir, `${name}.mp4`);
    const poster = join(videoDir, `${name}.poster.jpg`);
    try {
        // The comma inside min() is escaped so ffmpeg doesn't read it as a filter separator.
        runFfmpeg(FFMPEG, ['-y', '-i', webm, '-ss', leadInSeconds.toFixed(3), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
            '-r', '24', '-vf', 'scale=min(1280\\,iw):-2', mp4], { stdio: 'ignore' });
        try {
            runFfmpeg(FFMPEG, ['-y', '-ss', '1', '-i', mp4, '-frames:v', '1', '-q:v', '3', poster], { stdio: 'ignore' });
        } catch {
            // Shorter than a second: take the first frame.
            runFfmpeg(FFMPEG, ['-y', '-i', mp4, '-frames:v', '1', '-q:v', '3', poster], { stdio: 'ignore' });
        }
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
    return { name, mp4, poster };
}

async function main() {
    const { values } = parseArgs({
        options: {
            spec: { type: 'string' },
            refs: { type: 'string' },
            base: { type: 'string' },
            out: { type: 'string' },
            slug: { type: 'string' },
        },
    });
    for (const key of ['spec', 'refs', 'out', 'slug']) {
        if (!values[key]) {
            console.error('Usage: video.mjs --spec <file> --refs <file> --base <url> --out <dir> --slug <slug>');
            process.exit(2);
        }
    }
    const result = await recordVideo({
        spec: JSON.parse(readFileSync(values.spec, 'utf8')),
        refs: JSON.parse(readFileSync(values.refs, 'utf8')),
        base: values.base,
        out: resolvePath(values.out),
        slug: values.slug,
    });
    console.log(result ? `video  ${result.mp4}` : 'No video.actions in the spec: no video.');
}

if (process.argv[1] && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
}
