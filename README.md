# docs-capture

Boots a WordPress plugin in [WordPress Playground](https://wordpress.github.io/wordpress-playground/) so
[Jidocs](https://github.com/MetaSlider/metaslider-docs) can map its admin UI and capture how-to screenshots.
It runs as a reusable GitHub Actions workflow that Jidocs starts in the plugin's repository, and it is driven by
the plugin's `.jidocs/howto.json`.

This repository is **private** and holds no secrets and nothing plugin-specific. Its Actions **Access** setting
(Settings → Actions → General → Access) is "Accessible from repositories in the MetaSlider organization", which lets
plugin repositories call `capture.yml` and the action in `action.yml`. The workflow runs the toolkit as that action
rather than checking it out: a caller's `GITHUB_TOKEN` cannot read another private repository, but GitHub fetches an
accessible action by itself.

## Add a plugin

1. Copy `examples/gallery` into the plugin repository: `.jidocs/howto.json`, `.jidocs/seed.php` and
   `.github/workflows/docs-capture.yml`. It calls the copy of this repository in the plugin's own organization
   (`<org>/docs-capture/.github/workflows/capture.yml@<hash>`); Jidocs writes the right line in its setup PR.
2. Edit `.jidocs/howto.json` (below).
3. Write the seed (below).
4. Commit them to the branch Jidocs dispatches from: the repository's *default branch* setting in Jidocs, or
   GitHub's default branch when that is empty.
5. In Jidocs, open the repository's edit page, tick **Draft how-to guides from accepted docs gaps**, save, and press
   **Refresh UI map** in the **How-to capture toolkit** card.

The plugin's own code comes from the commit Jidocs passes. `.jidocs/howto.json`, the seed and the caller workflow
come from the dispatch branch.

### `.jidocs/howto.json`

```json
{
  "plugin": { "main_file": "ml-slider-lightbox.php", "slug": "ml-slider-lightbox" },
  "requires_plugins": ["ml-slider"],
  "seed": ".jidocs/seed.php",
  "admin_pages": [
    {
      "name": "Lightbox settings",
      "path": "admin.php?page=metaslider-lightbox&tab=behavior",
      "wait_for": "#wpbody-content form"
    }
  ],
  "guides_path": "docs/public/guides",
  "specs_path": "docs/guides-src",
  "style_guide": "docs/STYLE.md",
  "build": "composer install --no-dev"
}
```

| Key | |
|---|---|
| `plugin.main_file` | Required. The plugin's main PHP file, relative to the plugin folder. |
| `plugin.slug` | Optional. The folder the plugin is mounted under in WordPress. Default: the main file's name without `.php`. It must be a folder name (a-z, 0-9, `-` and `_`), so a main file with capitals or spaces needs an explicit slug. The checkout folder's name never matters. |
| `requires_plugins` | Optional. WordPress.org plugin slugs installed before yours. Only WordPress.org plugins work: there are no secrets to fetch private ones. |
| `seed` | Required. The seed file, relative to the repository root. |
| `admin_pages` | Required. The admin pages to map. Each has a `name`, a `path` (relative to `/wp-admin/`, may hold `{{placeholders}}`) and a `wait_for` selector that must become visible. Optional `actions` run before the controls are read. Closed panels, tabs and details are opened, and switches that are off are turned on one at a time, without `actions`; each control found that way names what revealed it in `opened_by`. A sign-up or welcome popup is closed first (its close, No thanks or Skip button, else Escape); one that stays open fails the page with "A popup covers the page: <selector>". Captures close popups the same way before a step's actions. |
| `front_pages` | Optional. Front-end pages that show the plugin's work, mapped after `admin_pages`. Same keys, but `path` is site-relative and starts with `/` (not `/wp-admin/`), such as `/?page_id={{page.gallery}}`. `actions` bring the page to the state worth showing, such as clicking an image to open a lightbox. |
| `guides_path`, `specs_path`, `style_guide` | Required. Where the repository keeps its guides, their capture specs and its style guide. Jidocs uses them when drafting (phase 2). |
| `build` | Optional. A shell command run in the plugin folder before boot, such as `composer install --no-dev`. |

### The seed

The seed is a PHP file run inside WordPress after the plugins are active. It creates demo content and prints a JSON
object of named references on its **last line**, such as `{"gallery.basic": 12}`. Those names fill `{{gallery.basic}}`
placeholders in `admin_pages` and `front_pages` paths and in capture specs. A placeholder name matches `[a-z0-9_.]+`, and an unknown
name is an error. If the seed throws, or its last line is not a JSON object, boot fails and prints the seed's own
output. See `examples/gallery/.jidocs/seed.php`.

## What the workflow takes and returns

Inputs (all strings), sent by Jidocs with `workflow_dispatch`:

| Input | |
|---|---|
| `commit` | The plugin commit to check out. |
| `mode` | `map` or `capture`. |
| `job` | Jidocs's capture job ID. The run is named `docs-capture <job>`, and Jidocs matches on that. |
| `spec_url` | The job URL: setup, demo content and capture spec (required in capture mode). See below. |

The job URL returns `{"setup": {...}, "demo_content": "<php>", "spec": {...} | null}`. The run writes `setup` to
`.jidocs/howto.json` and `demo_content` to `.jidocs/seed.php` in the setup directory before reading them, so the product repo
needs neither file; `spec` is the capture spec (`null` when mapping). A URL that returns a bare capture spec still works,
and then the setup and demo content come from the repo as before.

The result is one artifact, `docs-capture-<job>` (kept 7 days):

| File | When |
|---|---|
| `refs.json` | Always. The seed's references. |
| `ui-map.json` | Map mode. `{pages: [{name, path, area, ok, partial?, error?, entries}]}`, `area` being `admin` or `front`. Each entry has a label (from `label[for]`, a wrapping `label`, `aria-label`, `aria-labelledby`, its own text, a settings table row's first cell when that cell holds no controls, then `title` or `placeholder`), a role, a selector that matches exactly one element, its `id` and `name`, an optional `row`, and a `tab`: the nearest enclosing fieldset's legend, labelled container (a `section`, `[role=region]` or `[aria-labelledby]` element, by its labelled-by text or first heading) or active tab (`.nav-tab-active`, `[role=tab][aria-selected=true]`), else null. A plain `div` with a heading is not a tab; give a settings panel `role="region"` and `aria-labelledby` to name it. WordPress chrome (`#adminmenuwrap`, `#wpadminbar`, `#wpfooter`) is left out. `row` is a selector for the nearest container holding the control and its label element (`label[for]`, a wrapping `label` or the `aria-labelledby` target): a settings row, a form-table `tr`, the label itself. It is the row's `id`, else `tag.classes:has(<control selector>)` without state classes, else a path. It is left out when there is no label element or that container also holds another form control. |
| `failures/` | Map mode, when a page failed or mapped only part-way. `<n>-<page name>.jpg` is a screenshot at the moment it failed; `<n>-<page name>.txt` holds the page name, its URL and the whole error, with the browser's own log of what it waited for (`ui-map.json` keeps only the first line). `n` counts the pages from 1. |
| `results.json` | Capture mode. Always written: `{steps: [{name, ok, error?, html?}], video?}`; `video` is there only when the spec asks for a video. A top-level `error` means the spec or the browser setup failed. |
| `images/` | Capture mode. `<slug>-<step name>.png`. |
| `video/` | Capture mode, when the spec asks for a video. |

A page whose `wait_for` never appears, or whose action throws, is listed in the map with `ok: false` and its error
(`wait_for "<sel>" did not become visible within <n>s`, or `<verb> "<selector>" failed: <Playwright error>`);
the other pages are still mapped. When the browser's log shows why, the error says so: `<verb> "<selector>" failed: <element> covers
it, so the <verb> can't reach it (<Playwright error>)` when a dialog or notice is over the target, and `…within <n>s: <element> is on
the page but hidden` when the waited-for element is there but hidden. If the page loaded some controls first, they are kept in `entries` and the page also has
`partial: true` (a login screen is never partial). The run fails only when **no** page mapped or partly mapped; `ui-map.json` is still uploaded then, and
Jidocs shows each page's error on the failed job. In capture mode a failing step is
recorded in `results.json` and the next step still runs. A build, spec or boot failure fails the run.

**Browser.** On GitHub's Ubuntu runners the action uses the runner's own Google Chrome (`DOCS_CAPTURE_BROWSER_CHANNEL=chrome`),
so it installs no Chromium and runs no `apt-get`; only Playwright's small ffmpeg build is downloaded for video recording.
The MP4 encode uses the `ffmpeg-static` package's binary, fetched from GitHub by `npm ci` (the runner has no ffmpeg, and
installing it with apt took as long as the old Chromium install). Without Chrome on the runner it falls back to `playwright install --with-deps
chromium`, which took about ten minutes on a slow apt mirror. Locally, the toolkit uses Playwright's Chromium unless that
variable is set.

## Capture specs

A spec is JSON, as in Gallery's `steps.json`:

```json
{
  "slug": "lightbox-settings",
  "viewport": { "width": 1440, "height": 900 },
  "maxHeight": 1200,
  "setup": ["option update blogname Demo"],
  "steps": [
    {
      "name": "overview",
      "goto": "admin.php?page=metaslider-lightbox&tab=behavior",
      "waitFor": "#wpbody-content form",
      "actions": [{ "click": "#some-accordion" }],
      "highlight": "#some-field",
      "clip": "#wpbody-content form",
      "caption": "The Behavior tab"
    }
  ]
}
```

- `slug`: the image-name prefix. Without it the spec file's name is used. Either way it must be folder-style (a-z, 0-9, `-` and `_`).
- `setup`: an optional list of WP-CLI commands, with no placeholders, run at boot after the seed.
- `baseUrl`: optional. Used only when no base URL is passed on the command line.
- `goto` resolves against `<site>/wp-admin/`, so `admin.php?page=x` works, and so does `/front-page/`.
- Any string can hold `{{placeholders}}` from the seed's references.
- `waitFor`: a selector to wait for (15 s). Without `actions` it must be visible. **With `actions` it must be in the page (attached) before they run, and visible after them.** That lets it name the control the actions reveal, such as a field in a closed accordion. (Gallery's original scripts needed it visible before the actions.)
- `actions` verbs: `click`, `type`, `set`, `select`, `hover`, `scrollTo`, `key`, `wait`, `goto`. `frame: true` on an action targets the spec's `frameSelector` (default `iframe`).
- `highlight`, `clip`, `maxHeight`, `caption` and `video` (a block with `goto`, `actions` and an optional `name`) work as they did in Gallery.
- Pages outside `/wp-admin/` are captured without the WordPress admin bar, as a visitor sees them, in stills and in the video. Captures run logged in, and the bar would otherwise cover the top 32px, where a lightbox keeps its toolbar.
- A screenshot where at least 98% of the sampled pixels are within 8 of the most common colour counts as failed, with the error `screenshot looks blank`.

There is no login step: Playground's `--login` has already signed the browser in as `admin`.

## Run it locally

```sh
npm ci
npx playwright install chromium
node bin/run.mjs --mode map --plugin ../my-plugin --setup ../my-plugin --out out
node bin/run.mjs --mode capture --plugin ../my-plugin --setup ../my-plugin --out out \
    --spec-url file:///absolute/path/to/spec.steps.json
```

`bin/run.mjs` is the workflow's single entry point: it runs `build` if set, boots Playground, makes one warm-up
request to `/wp-admin/`, then maps or captures, and stops the server.

- `--plugin`: the plugin checkout.
- `--setup`: the folder holding `.jidocs/howto.json` and the seed (usually the same repository).
- `--out`: where the results go.
- `--spec-url` (capture mode): an `https:` or `file:` URL.
- `--slug` (optional): the image-name prefix; overrides the spec's `slug`.
- `--port` (optional, default `9400`).

The pieces also run on their own:

```sh
node bin/boot.mjs --plugin ../my-plugin --setup ../my-plugin --out out [--spec spec.json]
```

prints `BASE_URL=http://127.0.0.1:<port>` once WordPress is ready, logged in as `admin`, and leaves the server
running. It writes `refs.json`, `seed.log` and `server.pid` to `--out`. Stop it with `kill $(cat out/server.pid)`.
`bin/ui-map.mjs` and `bin/capture.mjs` take a running site's `--base` URL; run them with no arguments to see their usage.

Runtime: `@wp-playground/cli` pinned to 3.1.60, PHP 8.3, WordPress latest. Capture mode needs `ffmpeg` for video.

## Tests

```sh
npm test
```

## Releasing

Plugin repositories call the workflow at a full commit hash (pinned, so a moved tag cannot change what they run),
and the workflow runs the action at `<org>/docs-capture@v1` in the same copy, so the workflow and the scripts always match.
Every other action in `.github/workflows/capture.yml` is pinned to a commit hash with its version in a comment;
bump those by hand when a new version is worth taking.

To release a change:

1. Merge it to `main` and tag the merge commit: `git tag -a vX.Y.Z -m "vX.Y.Z" && git push origin vX.Y.Z`.
2. Move `v1` to the same commit, keeping the previous tag for rollback: `git tag -f v1 && git push -f origin v1`.
3. The `mirror` workflow copies the push and the tags to each customer organization's copy
   (`MetaSlider/docs-capture`, `publishpress/docs-capture`) on its own: one commit per push, with the action
   reference rewritten to that copy. Each run log ends with that copy's commit hash.
4. In the app repository, point the capture workflow sources at the new commit hashes, each organization's copy
   for its products (`capture.yml@<hash> # vX.Y.Z`), and merge that. New setup PRs then
   pin the new release; a plugin repository already set up keeps running the hash it has until its workflow file
   is updated.

Each copy needs a deploy key with write access on it, stored here as the secret its matrix entry in
`.github/workflows/mirror.yml` names (`MIRROR_KEY_METASLIDER`, `MIRROR_KEY_PUBLISHPRESS`), and its Actions access
set to its own organization. A new customer organization is one more matrix entry, key and copy.

Make a breaking change a new major tag (`v2`) and change `Jidocs/docs-capture@v1` in
`.github/workflows/capture.yml` to match.
