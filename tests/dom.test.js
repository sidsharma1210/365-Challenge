/*
 * Catches broken screen links: every element id the JavaScript looks up must exist in index.html.
 * A redesign that renames or removes an id would otherwise fail silently in the browser.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const htmlIds = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

const jsFiles = ['app.js', 'accounts.js', 'payments.js'].map((f) => path.join(ROOT, 'js', f));

// Ids that the scripts create at runtime (inside rendered dialog content), so they are not in index.html.
const RUNTIME_IDS = new Set(['payment-account']);

test('every id the scripts look up exists in index.html', () => {
  const missing = [];
  for (const file of jsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const lookups = [...src.matchAll(/\$\(['"`]#([A-Za-z0-9_-]+)['"`]\)/g), ...src.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)]
      .map((m) => m[1]);
    for (const id of new Set(lookups)) {
      if (!htmlIds.has(id) && !RUNTIME_IDS.has(id)) missing.push(`${path.basename(file)} → #${id}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('every form field the account form reads has a matching input and error slot', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'accounts.js'), 'utf8');
  const fields = [...src.matchAll(/const FIELDS = \[([^\]]+)\]/g)][0][1]
    .split(',').map((s) => s.trim().replace(/'/g, '')).filter(Boolean);
  const kebab = (n) => n.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  for (const f of fields) {
    assert.ok(htmlIds.has(`acc-${kebab(f)}`), `input #acc-${kebab(f)} exists`);
    assert.ok(html.includes(`data-err="${f}"`), `error slot for ${f} exists`);
  }
});

test('every dialog the scripts open or close exists', () => {
  for (const id of ['deposit-dialog', 'confirm-dialog', 'payment-dialog', 'detail-dialog', 'reset-dialog']) {
    assert.ok(new RegExp(`<dialog id="${id}"`).test(html), id);
  }
});

test('the bottom navigation links to every page', () => {
  for (const view of ['dashboard', 'pending', 'payments', 'completed', 'stats', 'settings']) {
    assert.ok(htmlIds.has(`view-${view}`), `view-${view} exists`);
    assert.ok(html.includes(`data-nav="${view}"`), `nav link for ${view}`);
  }
});

test('no page still advertises the old app name', () => {
  assert.ok(!/365 Days/.test(html), 'index.html uses the new name');
  const manifest = fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8');
  assert.ok(!/365 Days/.test(manifest));
});
