/*
 * End-to-end flow test in a simulated browser (jsdom).
 *
 * It loads the real index.html, bundles the real app.js, and drives it the way a user would:
 * adding bank accounts, paying by a UPI app, matching a bank statement, backing up,
 * restoring, and resetting. Browser-only pieces (dialog element, clipboard, QR code,
 * IndexedDB) are provided by small stand-ins, so this is a strong check but not a
 * replacement for testing in Chrome on a phone.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'fake-indexeddb/auto';
import { JSDOM } from 'jsdom';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let window;
let document;
let downloads = [];

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, label, timeout = 3000) {
  const start = Date.now();
  for (;;) {
    try { const v = fn(); if (v) return v; } catch { /* keep waiting */ }
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for: ${label}`);
    await sleep(15);
  }
}

function setValue(sel, value) {
  const el = $(sel);
  assert.ok(el, `${sel} exists`);
  el.value = value;
  el.dispatchEvent(new window.Event('input', { bubbles: true }));
  el.dispatchEvent(new window.Event('change', { bubbles: true }));
}

function submit(sel, submitterSel = null) {
  const form = $(sel);
  assert.ok(form, `${sel} exists`);
  const event = new window.Event('submit', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'submitter', {
    value: submitterSel ? $(submitterSel) : null,
  });
  form.dispatchEvent(event);
}
function click(el) {
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
}

before(async () => {
  const bundle = await esbuild.build({
    entryPoints: [path.join(ROOT, 'js/app.js')],
    bundle: true, format: 'iife', write: false, platform: 'browser', target: 'es2020',
  });
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    .replace(/<script[^>]*src="js\/vendor\/qrcode\.js"[^>]*><\/script>/, '')
    .replace(/<script type="module" src="js\/app\.js"><\/script>/, '');

  const { VirtualConsole } = await import('jsdom');
  const vc = new VirtualConsole();
  const dom = new JSDOM(html, { url: 'http://localhost/365/', pretendToBeVisual: true, runScripts: 'outside-only', virtualConsole: vc });
  window = dom.window;
  document = window.document;

  // Browser features that jsdom does not provide.
  window.indexedDB = globalThis.indexedDB;
  window.IDBKeyRange = globalThis.IDBKeyRange;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.scrollTo = () => {};
  window.Element.prototype.scrollIntoView = () => {};
  window.navigator.clipboard = { writeText: async () => {} };
  window.qrcode = () => ({ addData() {}, make() {}, createSvgTag: () => '<svg viewBox="0 0 10 10"></svg>' });
  window.URL.createObjectURL = (blob) => { downloads.push(blob); return `blob:test/${downloads.length}`; };
  window.URL.revokeObjectURL = () => {};
  // jsdom has no Blob.text(), which the browser provides and the app uses to read files.
  window.Blob.prototype.text = function text() {
    return new Promise((resolve, reject) => {
      const reader = new window.FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(this);
    });
  };

  // <dialog> with showModal/close, which jsdom does not implement.
  const proto = document.createElement('dialog').constructor.prototype;
  proto.showModal = function showModal() { this.setAttribute('open', ''); this.dispatchEvent(new window.Event('open')); };
  proto.close = function close(value) {
    if (value !== undefined) this.returnValue = value;
    this.removeAttribute('open');
    if (typeof this.onclose === 'function') this.onclose(new window.Event('close'));
    this.dispatchEvent(new window.Event('close'));
  };
  Object.defineProperty(proto, 'open', {
    get() { return this.hasAttribute('open'); },
    set(v) { if (v) this.setAttribute('open', ''); else this.removeAttribute('open'); },
  });

  window.eval(bundle.outputFiles[0].text);
  // Wait for init() to finish. refresh() writes this text only after every handler is attached.
  await waitFor(() => $('#settings-count').textContent.includes('deposits saved'), 'app initialised');
});

test('the app opens on the dashboard with the new branding and a zero start', () => {
  assert.equal(document.title, '365 Challenge');
  assert.equal($('#dash-goal').textContent, '₹66,795');
  assert.equal($('#dash-total').textContent, '₹0');
  assert.equal($('#dash-remaining').textContent, '₹66,795');
  assert.equal($('#dash-percent').textContent, '0.0%');
  assert.equal($('#view-dashboard').hidden, false);
});

test('a bank account is validated, saved with a masked number, and can be made the default', async () => {
  window.location.hash = '#settings';
  await waitFor(() => !$('#view-settings').hidden, 'settings view');

  // Wrong confirmation shows a field error and saves nothing.
  setValue('#acc-holder-name', 'Sid Sharma');
  setValue('#acc-bank-name', 'HDFC Bank');
  setValue('#acc-account-number', '50100123456789');
  setValue('#acc-account-number-confirm', '50100123456780');
  setValue('#acc-ifsc', 'HDFC0001234');
  setValue('#acc-upi-id', 'sid@okhdfcbank');
  submit('#account-form', '#acc-save-bank');
  await waitFor(() => /do not match/.test($('[data-err="accountNumberConfirm"]').textContent), 'mismatch message');
  assert.equal($$('.account-card').length, 0);

  // Correct details save.
  setValue('#acc-account-number-confirm', '50100123456789');
  submit('#account-form', '#acc-save-bank');
  await waitFor(() => $$('.account-card').length === 1, 'account card');
  const card = $('.account-card');
  assert.match(card.textContent, /••••••6789/, 'account number is masked');
  assert.doesNotMatch(card.textContent, /50100123456789/, 'full number is not shown on screen');
  assert.match(card.textContent, /Default/, 'first account becomes the default');
  assert.ok($('[data-act="copy"][data-label="IFSC copied"]'), 'IFSC has a copy button');
  assert.ok($('[data-act="copy"][data-label="Account number copied"]'), 'account number has a copy button');

   // Add a second bank account, then save its UPI details separately.
  setValue('#acc-holder-name', 'Sid Sharma');
  setValue('#acc-bank-name', 'State Bank of India');
  setValue('#acc-account-number', '123456789012');
  setValue('#acc-account-number-confirm', '123456789012');
  setValue('#acc-ifsc', 'SBIN0001234');
  setValue('#acc-upi-id', '');
  submit('#account-form', '#acc-save-bank');

  await waitFor(() => $$('.account-card').length === 2, 'second bank account');

  const sbi = $$('.account-card').find((c) => c.textContent.includes('State Bank of India'));
  assert.ok(sbi, 'SBI account exists');

  click(sbi.querySelector('[data-act="edit"]'));

  await waitFor(() => $('#acc-bank-name').value === 'State Bank of India', 'SBI account loaded for editing');

  setValue('#acc-upi-id', 'sid.sbi@sbi');
  submit('#account-form', '#acc-save-upi');

  await waitFor(() => {
    const card = $$('.account-card').find((c) => c.textContent.includes('State Bank of India'));
    return card && card.textContent.includes('sid.sbi@sbi');
  }, 'UPI details saved');

  const updatedSbi = $$('.account-card').find((c) => c.textContent.includes('State Bank of India'));
  click(updatedSbi.querySelector('[data-act="default"]'));

  await waitFor(() => $$('.account-card')[0].textContent.includes('State Bank of India'), 'default moved');
  assert.match($$('.account-card')[0].textContent, /Default/);
  });

test('completing a day updates the dashboard and shows it in recent transactions', async () => {
  window.location.hash = '#pending';
  await waitFor(() => !$('#view-pending').hidden, 'pending view');
  click($('[data-quick="5"]'));
  await waitFor(() => $('#dash-total').textContent === '₹5', 'total is ₹5');
  assert.equal($('#dash-completed').textContent, '1');
  assert.equal($('#dash-pending').textContent, '364');
  assert.equal($('#dash-today').textContent, 'Saved ✓', 'today shows as saved');
  assert.match($('#dash-recent').textContent, /Day 5/);
  assert.equal($('[data-quick="5"]'), null, 'completed day leaves the pending list');
});

test('pay by UPI: the dialog shows account details, UPI app buttons, and the day is NOT completed by opening an app', async () => {
  click($('[data-day="7"]'));
  await waitFor(() => $('#deposit-dialog').open, 'deposit dialog');
  click($('#deposit-upi'));
  await waitFor(() => $('#payment-dialog').open, 'payment dialog');
  assert.match($('#payment-body').textContent, /₹7/);
  assert.match($('#payment-body').textContent, /State Bank of India/, 'selected account is shown');

  click($('[data-pay-now]'));
  await waitFor(() => $('[data-open-app="gpay"]'), 'app buttons');
  const link = (id) => $(`[data-open-app="${id}"]`).getAttribute('href');
  assert.ok(link('gpay').startsWith('tez://upi/pay?'));
  assert.ok(link('phonepe').startsWith('phonepe://pay?'));
  assert.ok(link('paytm').startsWith('paytmmp://pay?'));
  assert.ok(link('bhim').startsWith('bhim://pay?'));
  assert.ok(link('any').startsWith('upi://pay?'));
  assert.match(link('any'), /am=7/);
  assert.match(link('any'), /pa=sid\.sbi%40sbi/);

  // The user opens Google Pay. This must only record the attempt.
  click($('[data-open-app="gpay"]'));
  await waitFor(() => /Opened in Google Pay/.test($('#payment-body').textContent), 'opened status');
  assert.equal($('#dash-total').textContent, '₹5', 'total unchanged');
  assert.equal($('#dash-completed').textContent, '1', 'day 7 is not completed');
  assert.equal($('[data-quick="7"]') !== null || $('[data-day="7"]') !== null, true);

  click($('#payment-body [data-close]'));
  window.location.hash = '#payments';
  await waitFor(() => /Awaiting verification/.test($('#payments-body').textContent), 'awaiting verification row');
  assert.match($('#payments-body').textContent, /365D7/);
});

test('reconciliation: a bank credit with the reference completes the day exactly once', async () => {
  const today = new Date();
  const dd = String(today.getDate()).padStart(2, '0');
  const mm = String(today.getMonth() + 1).padStart(2, '0');
  const yyyy = today.getFullYear();
  const ref = $('#payments-body code').textContent;
  assert.match(ref, /^365D7/);
  const csv = `Date,Narration,Debit,Credit\n${dd}/${mm}/${yyyy},UPI/CR/${ref}/SID SHARMA,,7\n${dd}/${mm}/${yyyy},ATM WITHDRAWAL,500,\n`;
  const input = $('#statement-file');
  const file = new window.File([csv], 'statement.csv', { type: 'text/csv' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('#map-card') && !$('#map-card').hidden, 'column mapping shown');
  click($('#map-apply'));
  await waitFor(() => $('[data-confirm]'), 'match suggestion');
  assert.match($('#match-list').textContent, /Reference found in the bank narration/);

  click($('[data-confirm]'));
  await waitFor(() => $('#dash-total').textContent === '₹12', 'total is ₹12 after the match');
  assert.equal($('#dash-completed').textContent, '2');
  assert.match($('#payments-body').textContent, /Verified/);

  // Uploading the same statement again must not count the bank line twice.
  Object.defineProperty(input, 'files', { value: [new window.File([csv], 'statement.csv', { type: 'text/csv' })], configurable: true });
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('#map-card') && !$('#map-card').hidden, 'mapping again');
  click($('#map-apply'));
  await sleep(40);
  assert.equal($('[data-confirm]'), null, 'no second suggestion for the used bank line');
  assert.equal($('#dash-total').textContent, '₹12', 'total still ₹12');
});

test('backup: the JSON includes payments and bank accounts, and restoring it puts everything back', async () => {
  downloads = [];
  click($('#export-json'));
  await waitFor(() => downloads.length === 1, 'backup downloaded');
  const text = await downloads[0].text();
  const backup = JSON.parse(text);
  assert.equal(backup.version, 2);
  assert.equal(backup.deposits.length, 2);
  assert.equal(backup.payments.length, 1);
  assert.equal(backup.payments[0].status, 'matched');
  assert.equal(backup.bankAccounts.length, 2, 'both bank accounts are in the backup');
  assert.ok(backup.bankAccounts.every((a) => a.id && a.holderName));

  // Restore into the same app: confirm the replace dialog, then check the result.
  window.location.hash = '#settings';
  const file = new window.File([text], 'backup.json', { type: 'application/json' });
  const input = $('#import-file');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => !$('#confirm-dialog').hidden && $('#confirm-dialog').open, 'replace confirmation');
  $('#confirm-dialog').close('confirm');
  await waitFor(() => $('#dash-total').textContent === '₹12', 'restored total');
  assert.equal($$('.account-card').length, 2, 'accounts restored');
  assert.match($('#payments-body').textContent, /Verified/, 'payment history restored');
});

test('a backup from the old version 1 app (no payments, no accounts) restores without deleting what is on the device', async () => {
  const v1 = { app: '365-days-savings-challenge', version: 1, exportedAt: 'x', deposits: [{ day: 30, date: '2026-02-01', timestamp: '2026-02-01T00:00:00.000Z', note: 'old' }], undoneLog: [] };
  const input = $('#import-file');
  Object.defineProperty(input, 'files', { value: [new window.File([JSON.stringify(v1)], 'old.json', { type: 'application/json' })], configurable: true });
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('#confirm-dialog').open, 'replace confirmation');
  $('#confirm-dialog').close('confirm');
  await waitFor(() => $('#dash-total').textContent === '₹30', 'v1 deposits restored');
  assert.equal($$('.account-card').length, 2, 'bank accounts were kept');
  assert.match($('#payments-body').textContent, /Verified/, 'payment history was kept because the old backup had none');
});

test('reset clears deposits and payments but keeps bank accounts, and asks for the word RESET', async () => {
  window.location.hash = '#settings';
  click($('#reset-open'));
  await waitFor(() => $('#reset-dialog').open, 'reset dialog');
  $('#reset-input').value = 'reset';
  submit('#reset-form');
  assert.match($('#reset-error').textContent, /RESET exactly/);

  $('#reset-input').value = 'RESET';
  submit('#reset-form');
  await waitFor(() => $('#dash-total').textContent === '₹0', 'reset total');
  assert.equal($('#dash-completed').textContent, '0');
  assert.equal($$('.account-card').length, 2, 'bank accounts survive a reset');
});
