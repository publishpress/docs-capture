#!/usr/bin/env node
/**
 * The workflow's single entry point: build (if configured), boot Playground, map or capture,
 * then stop the server.
 *
 *   node bin/run.mjs --mode map|capture --plugin <dir> --setup <dir> --out <dir>
 *                    [--spec-url <https:|file: URL>] [--slug <slug>] [--port 9400]
 *
 * --spec-url is a job ({setup, demo_content, spec}, written to <setup>/.jidocs/) or a bare spec.
 * The capture slug (image-name prefix) is --slug, else the spec's `slug`, else the spec file name.
 *
 * map:     writes <out>/refs.json and <out>/ui-map.json, plus <out>/failures/ for pages that failed; exits non-zero when no
 *          page mapped.
 * capture: fetches the spec to <out>/spec.json, writes refs.json, images/, video/ and
 *          results.json. A failing step is recorded in results.json, not in the exit code.
 * A build, spec or boot failure exits non-zero.
 */
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { LEGACY_SETUP_FOLDER, loadSetupConfig, SETUP_FOLDER } from '../lib/config.mjs';
import { boot } from './boot.mjs';
import { buildMap, exitCodeFor } from './ui-map.mjs';
import { capture } from './capture.mjs';
import { recordVideo } from './video.mjs';

/** Reads the text behind an https: (fetched) or file: URL. */
async function readUrl(specUrl) {
    const url = new URL(specUrl);
    if (url.protocol === 'file:') return readFileSync(fileURLToPath(url), 'utf8');
    if (url.protocol === 'https:') {
        const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
        if (!response.ok) throw new Error(`Could not download the spec: HTTP ${response.status}`);
        return response.text();
    }
    throw new Error(`--spec-url must be an https: or file: URL, not ${url.protocol}`);
}

function writeSpec(text, out) {
    mkdirSync(out, { recursive: true });
    const file = join(out, 'spec.json');
    writeFileSync(file, text);
    return file;
}

function parseJson(text, label) {
    try {
        return JSON.parse(text);
    } catch (error) {
        throw new Error(`${label} is not valid JSON: ${error.message}`);
    }
}

/**
 * Reads the spec from an https: (fetched) or file: URL and writes it to <out>/spec.json.
 * @returns {Promise<string>} the written file
 */
export async function saveSpec(specUrl, out) {
    const text = await readUrl(specUrl);
    parseJson(text, 'The spec');
    return writeSpec(text, out);
}

/**
 * Reads the job URL. A job is {setup, demo_content, spec}: the setup file and demo content are
 * written to <setup>/.jidocs/ (the seed also to
 * <setup>/.scribe/seed.php, for setups saved before the rename) and the spec (when not null) to <out>/spec.json. Anything else is a
 * bare capture spec, saved to <out>/spec.json as before.
 * @returns {Promise<{spec: object|null, fromJob: boolean}>}
 */
export async function loadJob(specUrl, setup, out) {
    const text = await readUrl(specUrl);
    const data = parseJson(text, 'The spec');
    if (data === null || typeof data !== 'object' || Array.isArray(data) || !('setup' in data)) {
        writeSpec(text, out);
        return { spec: data, fromJob: false };
    }
    if (data.setup === null || typeof data.setup !== 'object' || Array.isArray(data.setup)) {
        throw new Error("The job's setup file is not valid JSON.");
    }
    if (typeof data.demo_content !== 'string') {
        throw new Error("The job's demo content is missing.");
    }
    const dir = join(setup, SETUP_FOLDER);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'howto.json'), JSON.stringify(data.setup, null, 2));
    writeFileSync(join(dir, 'seed.php'), data.demo_content);
    // Setups saved before the rename name `.scribe/seed.php` as their seed, so the demo content is there too.
    const legacy = join(setup, LEGACY_SETUP_FOLDER);
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, 'seed.php'), data.demo_content);
    const spec = data.spec ?? null;
    if (spec !== null) writeSpec(JSON.stringify(spec, null, 2), out);
    return { spec, fromJob: true };
}

/** `style-images.steps.json` → `style-images`. */
export function slugFromUrl(specUrl) {
    return basename(new URL(specUrl).pathname).replace(/(\.steps)?\.json$/i, '');
}

/**
 * The image-name prefix: --slug, else the spec's own `slug`, else the spec URL's file name.
 * It becomes part of file names, so only a-z, 0-9, - and _ are allowed.
 */
export function slugFor(spec, specUrl, override) {
    const slug = override || spec.slug || slugFromUrl(specUrl);
    if (typeof slug !== 'string' || !/^[a-z0-9_-]+$/.test(slug)) {
        throw new Error(`The slug ${JSON.stringify(slug)} must use only a-z, 0-9, - and _`);
    }
    return slug;
}

/**
 * One GET of wp-admin, so a cold server has compiled its first page before a 15 s wait starts.
 * Playground's --login answers the first request with cookies and a redirect to the same URL,
 * so redirects are followed by hand, carrying the cookies (fetch keeps none).
 */
export async function warmUp(baseUrl, { timeout = 60_000 } = {}) {
    const started = Date.now();
    const cookies = new Map();
    let url = `${baseUrl.replace(/\/+$/, '')}/wp-admin/`;
    try {
        for (let hop = 0; hop < 5; hop++) {
            const response = await fetch(url, {
                redirect: 'manual',
                headers: { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
                signal: AbortSignal.timeout(timeout),
            });
            for (const line of response.headers.getSetCookie()) {
                const [pair] = line.split(';');
                const at = pair.indexOf('=');
                cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1));
            }
            await response.text();
            const location = response.headers.get('location');
            if (response.status < 300 || response.status >= 400 || !location) {
                console.log(`Warm-up: HTTP ${response.status} in ${Date.now() - started} ms`);
                return;
            }
            url = new URL(location, url).href;
        }
        console.warn('Warm-up: too many redirects; carrying on.');
    } catch (error) {
        console.warn(`Warm-up request failed (${error.message}); carrying on.`);
    }
}

async function main() {
    const { values } = parseArgs({
        options: {
            mode: { type: 'string' },
            plugin: { type: 'string' },
            setup: { type: 'string' },
            out: { type: 'string' },
            'spec-url': { type: 'string' },
            slug: { type: 'string' },
            port: { type: 'string', default: '9400' },
        },
    });
    const usage = 'Usage: run.mjs --mode map|capture --plugin <dir> --setup <dir> --out <dir> [--spec-url <url>] [--slug <slug>]';
    if (!['map', 'capture'].includes(values.mode) || !values.plugin || !values.setup || !values.out) {
        throw new Error(usage);
    }
    if (values.mode === 'capture' && !values['spec-url']) {
        throw new Error('--spec-url is required in capture mode');
    }
    const plugin = resolvePath(values.plugin);
    const setup = resolvePath(values.setup);
    const out = resolvePath(values.out);
    mkdirSync(out, { recursive: true });

    let job = { spec: null, fromJob: false };
    if (values['spec-url']) job = await loadJob(values['spec-url'], setup, out);

    const config = loadSetupConfig(setup);
    if (config.build) {
        console.log(`Build: ${config.build}`);
        execSync(config.build, { cwd: plugin, stdio: 'inherit' });
    }

    let specFile;
    let spec;
    let slug;
    if (values.mode === 'capture') {
        if (!job.spec) throw new Error('The job has no capture spec.');
        specFile = join(out, 'spec.json');
        spec = job.spec;
        slug = slugFor(spec, values['spec-url'], values.slug);
    }

    const server = await boot({ plugin, setup, out, spec: specFile, port: values.port });
    console.log(`Booted at ${server.baseUrl} (log: ${server.logFile})`);
    try {
        await warmUp(server.baseUrl);
        if (values.mode === 'map') {
            // A failed page leaves a screenshot and its whole error in out/failures/, uploaded with the map.
            const map = await buildMap({ config, refs: server.refs, baseUrl: server.baseUrl, failuresDir: join(out, 'failures') });
            writeFileSync(join(out, 'ui-map.json'), JSON.stringify(map, null, 2));
            for (const page of map.pages) {
                console.log(`${page.ok ? 'ok    ' : 'FAILED'} ${page.name}: ${page.ok ? `${page.entries.length} controls` : page.error}`);
            }
            process.exitCode = exitCodeFor(map);
            return;
        }

        const options = { spec, refs: server.refs, base: server.baseUrl, out, slug };
        const results = await capture(options);
        if (spec.video) {
            try {
                const video = await recordVideo(options);
                if (video) {
                    results.video = { ok: true, name: video.name };
                    console.log(`ok     video ${video.name}`);
                }
            } catch (error) {
                results.video = { ok: false, error: String(error.message).split('\n')[0] };
                console.log(`FAILED video: ${results.video.error}`);
            }
            writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
        }
    } finally {
        await server.stop();
    }
}

if (process.argv[1] && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
