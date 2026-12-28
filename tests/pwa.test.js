/*
 * Checks the files that make the app installable and usable offline.
 * These are static checks: they read the files and confirm they are consistent.
 * Real installation and offline behaviour must still be tested in Chrome on Android (see README).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function pngSize(rel) {
  const buf = fs.readFileSync(path.join(ROOT, rel));
  assert.equal(buf.toString('ascii', 1, 4), 'PNG', `${rel} is a PNG`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const manifest = JSON.parse(read('manifest.json'));

test('manifest has the app name, standalone display and theme colours', () => {
  assert.equal(manifest.name, '365 Challenge');
  assert.equal(manifest.short_name, '365 Challenge');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, './index.html');
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
});

test('manifest icons exist and their pixel size matches the declared size', () => {
  const sizes = manifest.icons.map((i) => i.sizes);
  for (const icon of manifest.icons) {
    const { width, height } = pngSize(icon.src);
    assert.equal(`${width}x${height}`, icon.sizes, `${icon.src} is ${icon.sizes}`);
  }
  assert.ok(sizes.includes('192x192'), 'a 192px icon is required for installation');
  assert.ok(sizes.includes('512x512'), 'a 512px icon is required for installation');
});

test('a maskable icon is provided for Android adaptive icons', () => {
  assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'));
});

test('manifest shortcuts point to pages in the app', () => {
  for (const s of manifest.shortcuts) {
    assert.ok(s.url.startsWith('./index.html#'));
  }
});

test('index.html links the manifest, icons and stylesheet, and sets the mobile theme colour', () => {
  const html = read('index.html');
  assert.match(html, /<link rel="manifest" href="manifest\.json">/);
  assert.match(html, /<meta name="theme-color" content="#047857">/);
  assert.match(html, /<title>365 Challenge<\/title>/);
  assert.match(html, /apple-touch-icon" sizes="180x180" href="icons\/apple-touch-icon\.png"/);
  assert.match(html, /href="css\/styles\.css"/);
  assert.match(html, /viewport-fit=cover/, 'safe-area support for notched phones');
});

test('the app registers the service worker from the app folder, so it covers the whole app', () => {
  const app = read('js/app.js');
  assert.match(app, /navigator\.serviceWorker\.register\('\.\/service-worker\.js'\)/);
});

// ---- service worker ----
const sw = read('service-worker.js');
const shellBlock = sw.slice(sw.indexOf('const APP_SHELL = ['), sw.indexOf('];', sw.indexOf('const APP_SHELL = [')) + 2);
const shell = [...shellBlock.matchAll(/'([^']+)'/g)].map((m) => m[1]);

test('every file in the offline list exists on disk', () => {
  for (const entry of shell) {
    if (entry === './') continue;
    assert.ok(fs.existsSync(path.join(ROOT, entry)), `${entry} is missing`);
  }
});

test('the offline list includes every app file, so the app works offline', () => {
  const appFiles = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      const rel = path.posix.join(dir, name);
      const full = path.join(ROOT, rel);
      if (fs.statSync(full).isDirectory()) walk(rel);
      else if (/^(css|js|icons)\//.test(rel) || rel === 'index.html' || rel === 'manifest.json') appFiles.push(rel);
    }
  };
  for (const d of ['css', 'js', 'icons']) walk(d);
  appFiles.push('index.html', 'manifest.json');
  const listed = new Set(shell.map((s) => s.replace(/^\.\//, '')));
  const missing = appFiles.filter((f) => !listed.has(f));
  assert.deepEqual(missing, [], `these app files are not cached offline: ${missing.join(', ')}`);
});

test('the offline list has no links to other websites (everything must be local)', () => {
  for (const entry of shell) assert.ok(!/^https?:/.test(entry), entry);
});

test('the service worker never touches saved data (IndexedDB or localStorage)', () => {
  assert.ok(!/indexedDB|localStorage|sessionStorage/.test(sw), 'savings data stays out of the cache');
});

test('the service worker only caches its own app files and never other websites', () => {
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  assert.match(sw, /name\.startsWith\('365-challenge-'\)/, 'old caches are removed, only ours');
});
