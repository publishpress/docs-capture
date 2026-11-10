/**
 * The browser every page runs in. In CI the action sets DOCS_CAPTURE_BROWSER_CHANNEL=chrome when the
 * runner already has Google Chrome, so no Chromium download or apt-get install is needed; anywhere
 * else it is Playwright's own Chromium.
 */
import { chromium } from '@playwright/test';

/** @param {Record<string, string|undefined>} env */
export function launchOptions(env = process.env) {
    const channel = env.DOCS_CAPTURE_BROWSER_CHANNEL;
    return channel ? { channel } : {};
}

/**
 * Captures run logged in, so on the front end WordPress's admin bar covers the top 32px of the
 * page, where overlays such as a lightbox keep their toolbar. Visitors never see the bar, so
 * hide it and the margin WordPress adds for it on every page outside /wp-admin/.
 * For `context.addInitScript`: it runs again on every navigation, `goto` actions included.
 */
export const HIDE_FRONT_ADMIN_BAR_JS = `(() => {
  if (location.pathname.includes('/wp-admin/')) return;
  const hide = () => {
    const style = document.createElement('style');
    style.id = 'docs-capture-hide-admin-bar';
    style.textContent = '#wpadminbar{display:none!important}html:root{margin-top:0!important}';
    document.head.appendChild(style);
  };
  // The script runs before the page is parsed, when there is no <head> yet.
  if (document.head) hide();
  else document.addEventListener('DOMContentLoaded', hide);
})();`;

/** @returns {Promise<import('@playwright/test').Browser>} */
export function launchBrowser() {
    return chromium.launch(launchOptions());
}
