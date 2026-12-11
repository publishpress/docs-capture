#!/usr/bin/env node
/**
 * Boots a plugin in WordPress Playground from its `.jidocs/howto.json`.
 *
 *   node bin/boot.mjs --plugin <dir> --setup <dir> --out <dir> [--spec <file>] [--port 9400]
 *
 * Leaves the server running, writes <out>/refs.json and <out>/server.pid, and prints
 * BASE_URL=http://127.0.0.1:<port>. `boot()` is the same thing for other scripts, with stop().
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadSetupConfig } from '../lib/config.mjs';
import { buildBlueprint, OUT_DIR, SETUP_DIR } from '../lib/blueprint.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'node_modules', '.bin', 'wp-playground-cli');
const CLI_SCRIPT = join(ROOT, 'node_modules', '@wp-playground', 'cli', 'wp-playground.js');
const BOOT_TIMEOUT_MS = 180_000;
const READY = /Ready! WordPress is running on (http:\/\/\S+)/;
const BLUEPRINT_FAILED = 'Error when executing the blueprint';

export class BootError extends Error {
    constructor(message) {
        super(message);
        this.name = 'BootError';
    }
}

/**
 * @param {{plugin: string, setup: string, out: string, spec?: string, port?: number|string}} options
 * @returns {Promise<{baseUrl: string, refs: Record<string, string|number>, pid: number, logFile: string, stop(): Promise<void>}>}
 */
export async function boot({ plugin, setup, out, spec, port = 9400 }) {
    plugin = resolvePath(plugin);
    setup = resolvePath(setup);
    out = resolvePath(out);

    const config = loadSetupConfig(setup);
    const setupCommands = spec ? JSON.parse(readFileSync(spec, 'utf8')).setup ?? [] : [];
    if (!Array.isArray(setupCommands) || !setupCommands.every((c) => typeof c === 'string')) {
        throw new BootError('The spec\'s "setup" must be a list of WP-CLI command strings');
    }

    const slug = config.slug;
    mkdirSync(out, { recursive: true });
    for (const stale of ['refs.json', 'seed.log', 'server.pid']) {
        rmSync(join(out, stale), { force: true });
    }

    const work = mkdtempSync(join(tmpdir(), 'docs-capture-'));
    const blueprintFile = join(work, 'blueprint.json');
    const logFile = join(work, 'server.log');
    writeFileSync(blueprintFile, JSON.stringify(buildBlueprint(config, { setup: setupCommands }), null, 2));

    const log = openSync(logFile, 'a');
    const windows = process.platform === 'win32';
    const mounts = windows ? [
        '--mount-dir-before-install', plugin, `/wordpress/wp-content/plugins/${slug}`,
        '--mount-dir-before-install', setup, SETUP_DIR,
        '--mount-dir-before-install', out, OUT_DIR,
    ] : [
        `--mount-before-install=${plugin}:/wordpress/wp-content/plugins/${slug}`,
        `--mount-before-install=${setup}:${SETUP_DIR}`,
        `--mount-before-install=${out}:${OUT_DIR}`,
    ];
    const child = spawn(windows ? process.execPath : CLI, [
        ...(windows ? [CLI_SCRIPT] : []), 'server',
        `--port=${port}`,
        ...mounts,
        `--blueprint=${blueprintFile}`,
        '--login',
    ], { detached: true, stdio: ['ignore', log, log] });
    child.unref();

    let exited = false;
    const exit = new Promise((done) => child.once('exit', () => { exited = true; done(); }));
    const stop = async () => {
        if (exited) return;
        try {
            if (windows) child.kill('SIGTERM');
            else process.kill(-child.pid, 'SIGTERM');
        } catch {
            return;
        }
        const killed = await Promise.race([exit.then(() => true), sleep(10_000).then(() => false)]);
        if (!killed) {
            try {
                if (windows) child.kill('SIGKILL');
                else process.kill(-child.pid, 'SIGKILL');
            } catch { /* already gone */ }
            await exit;
        }
    };

    const fail = async (reason) => {
        await stop();
        throw new BootError(failureReport(reason, out, logFile));
    };

    const started = Date.now();
    let baseUrl;
    for (;;) {
        const text = readFileSync(logFile, 'utf8');
        if (text.includes(BLUEPRINT_FAILED)) await fail('The blueprint failed.');
        baseUrl = text.match(READY)?.[1];
        if (baseUrl) break;
        if (exited) await fail(`Playground exited with code ${child.exitCode}.`);
        if (Date.now() - started > BOOT_TIMEOUT_MS) await fail(`Playground was not ready after ${BOOT_TIMEOUT_MS / 1000} s.`);
        await sleep(250);
    }

    let refs;
    try {
        refs = readRefs(join(out, 'refs.json'));
    } catch (error) {
        await fail(error.message);
    }

    return {
        baseUrl,
        refs,
        pid: child.pid,
        logFile,
        stop,
    };
}

/**
 * The seed's references. A missing file or anything but a JSON object is a BootError naming refs.json.
 * @returns {Record<string, string|number>}
 */
export function readRefs(refsFile) {
    if (!existsSync(refsFile)) throw new BootError('The seed did not write refs.json.');
    let refs;
    try {
        refs = JSON.parse(readFileSync(refsFile, 'utf8'));
    } catch (error) {
        throw new BootError(`refs.json is not valid JSON: ${error.message}`);
    }
    if (refs === null || typeof refs !== 'object' || Array.isArray(refs)) {
        throw new BootError('refs.json is not a JSON object.');
    }
    return refs;
}

function failureReport(reason, out, logFile) {
    const parts = [`Boot failed: ${reason}`];
    const seedLog = join(out, 'seed.log');
    if (existsSync(seedLog)) {
        parts.push(`--- seed.log ---\n${readFileSync(seedLog, 'utf8').trim()}`);
    }
    if (existsSync(logFile)) {
        parts.push(`--- Playground log (last 40 lines) ---\n${readFileSync(logFile, 'utf8').trim().split('\n').slice(-40).join('\n')}`);
    }
    return parts.join('\n\n');
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function main() {
    const { values } = parseArgs({
        options: {
            plugin: { type: 'string' },
            setup: { type: 'string' },
            out: { type: 'string' },
            spec: { type: 'string' },
            port: { type: 'string', default: '9400' },
        },
    });
    for (const key of ['plugin', 'setup', 'out']) {
        if (!values[key]) throw new BootError(`--${key} is required`);
    }

    const server = await boot(values);
    writeFileSync(join(resolvePath(values.out), 'server.pid'), `${server.pid}\n`);
    console.error(`Playground log: ${server.logFile}`);
    // The server is detached and unref'd, so this process ends once stdout is flushed.
    console.log(`BASE_URL=${server.baseUrl}`);
}

if (process.argv[1] && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
