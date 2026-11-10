/**
 * Builds the WordPress Playground blueprint for a Config.
 *
 * Mount points (set by bin/boot.mjs with --mount-before-install):
 *   /wordpress/wp-content/plugins/<slug>  the plugin checkout
 *   /scribe-setup                        the repository holding .scribe/ (howto.json and the seed)
 *   /scribe-out                          the output folder; Playground hides runPHP output, so files here are the only channel
 */

export const SETUP_DIR = '/scribe-setup';
export const OUT_DIR = '/scribe-out';

const phpString = (value) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * PHP that runs the seed and writes its last output line (a JSON object) to refs.json.
 * seed.log always gets the seed's output and the last PHP error, so a seed that throws
 * or prints no JSON fails boot with its own output.
 * @param {string} seed path relative to the setup folder, such as `.scribe/seed.php`
 */
export function seedCode(seed) {
    const seedPath = phpString(`${SETUP_DIR}/${seed.replace(/^\.?\//, '')}`);
    return `<?php
register_shutdown_function(function () {
    $output = ob_get_level() > 0 ? (string) ob_get_contents() : '';
    $error = error_get_last();
    if ($error) {
        $output .= "\\nLast PHP error: " . $error['message'] . ' in ' . $error['file'] . ':' . $error['line'] . "\\n";
    }
    file_put_contents('${OUT_DIR}/seed.log', $output);
});
ob_start();
require '/wordpress/wp-load.php';
try {
    require ${seedPath};
} catch (\\Throwable $e) {
    echo "\\nThe seed threw " . get_class($e) . ': ' . $e->getMessage() . ' in ' . $e->getFile() . ':' . $e->getLine() . "\\n";
    exit(1);
}
$lines = array_values(array_filter(array_map('trim', explode("\\n", (string) ob_get_contents())), 'strlen'));
$last = $lines ? $lines[count($lines) - 1] : '';
$refs = json_decode($last);
if (!is_object($refs)) {
    echo "\\nThe seed's last line is not a JSON object: " . ($last === '' ? '(no output)' : $last) . "\\n";
    exit(1);
}
file_put_contents('${OUT_DIR}/refs.json', json_encode($refs));
`;
}

/**
 * @param {import('./config.mjs').Config} config
 * @param {{setup?: string[]}} [options] The plugin is mounted and activated under `config.slug`.
 */
export function buildBlueprint(config, { setup = [] } = {}) {
    return {
        landingPage: '/wp-admin/',
        preferredVersions: { php: '8.3', wp: 'latest' },
        steps: [
            { step: 'login', username: 'admin' },
            ...config.requiresPlugins.map((slug) => ({
                step: 'installPlugin',
                pluginData: { resource: 'wordpress.org/plugins', slug },
            })),
            { step: 'activatePlugin', pluginPath: `${config.slug}/${config.mainFile}` },
            { step: 'runPHP', code: seedCode(config.seed) },
            ...setup.map((command) => ({ step: 'wp-cli', command })),
        ],
    };
}
