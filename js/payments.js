import { formatINR, escapeHtml, todayString } from './logic.js';
import {
  makePaymentRef, buildUpiLink, buildAppLink, UPI_APPS, parseCsv, detectColumns,
  parseStatement, suggestMatches,
} from './upi.js';
import * as store from './storage.js';
import { chooseAccountFor, getAccounts, getAccount, copyText } from './accounts.js';
import { canReceiveUpi, maskAccountNumber } from './bank.js';

// Only the display preference lives in localStorage. Receiving accounts are in IndexedDB.
const UPI_SETTINGS_KEY = 'upiSettings';
const METHOD_LABEL = 'UPI (manual reconciliation)';
const GATEWAY_LABEL = 'None: confirmed by bank statement';
const STATUS_LABEL = {
  pending: 'Awaiting verification',
  matched: 'Verified (bank statement)',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const state = {
  payments: [],
  bankLines: [],
  filter: 'all',
  statement: null,     // { rows, headers }
  suggestions: [],
};

let hooks = null;
const $ = (sel) => document.querySelector(sel);

/* ---------- setup ---------- */

export async function initPayments(h) {
  hooks = h;
  await loadPayments();
  renderUpiSettings(); // fill once; refresh() must not overwrite what the user is typing
  bindPaymentEvents();
}

export async function loadPayments() {
  const [payments, bankLines] = await Promise.all([store.getAllPayments(), store.getAllBankLines()]);
  state.payments = payments.sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
  state.bankLines = bankLines;
}

/** Used by backup export and import. */
export function paymentsForBackup() {
  return {
    payments: state.payments.map((p) => ({ ...p })),
    bankLines: state.bankLines.map((b) => ({ ...b })),
  };
}

/* ---------- settings ---------- */

export function getUpiSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(UPI_SETTINGS_KEY) || '{}');
    return { experience: 'auto', ...saved };
  } catch {
    return { experience: 'auto' };
  }
}

function isMobileDevice() {
  return window.matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

function resolvedExperience(settings) {
  if (settings.experience === 'app' || settings.experience === 'qr') return settings.experience;
  return isMobileDevice() ? 'app' : 'qr';
}

function renderUpiSettings() {
  $('#upi-experience').value = getUpiSettings().experience;
}

function saveUpiSettings(e) {
  e.preventDefault();
  const experience = $('#upi-experience').value;
  // Keep any older keys, and write only the display preference.
  localStorage.setItem(UPI_SETTINGS_KEY, JSON.stringify({ ...getUpiSettings(), experience }));
  hooks.toast('Payment display settings saved');
}

/* ---------- payment records ---------- */

function pendingPaymentForDay(day) {
  return state.payments.find((p) => p.day === day && p.status === 'pending') || null;
}

/**
 * Reuses an open payment for the day, so repeated clicks never create duplicates.
 * The new payment copies the payee details at creation time, so later edits to the bank
 * account cannot change where an existing payment was meant to go.
 */
async function createOrReusePayment(day, accountId) {
  const existing = pendingPaymentForDay(day);
  if (existing) return existing;

  const account = getAccount(accountId);
  if (!canReceiveUpi(account)) throw new Error('Choose a bank account that has a UPI ID.');

  let ref;
  do {
    ref = makePaymentRef(day);
  } while (state.payments.some((p) => p.ref === ref));

  const now = new Date().toISOString();
  const payment = {
    ref,
    day,
    amount: day,
    status: 'pending',
    createdAt: now,
    createdDate: todayString(),
    updatedAt: now,
    method: METHOD_LABEL,
    gateway: GATEWAY_LABEL,
    payeeAccountId: account.id,
    payeeName: account.holderName,
    payeeVpa: account.upiId,
    payeeBank: account.bankName,
    payeeMaskedAccount: account.accountNumber ? maskAccountNumber(account.accountNumber) : '',
    appOpenedAt: null,
    appOpenedVia: null,
  };
  await store.putPayment(payment);
  state.payments.push(payment);
  return payment;
}

async function setPaymentStatus(ref, status) {
  const payment = state.payments.find((p) => p.ref === ref);
  if (!payment || payment.status !== 'pending') return;
  const updated = { ...payment, status, updatedAt: new Date().toISOString() };
  await store.putPayment(updated);
  Object.assign(payment, updated);
  // Return to the calendar: close the dialog if it shows this payment. The day stays pending.
  const dlg = $('#payment-dialog');
  if (dlg.open && dlg.dataset.ref === ref) dlg.close();
  renderPayments();
  hooks.refresh();
  hooks.toast(status === 'failed'
    ? `Payment ${ref} marked failed. Day ${payment.day} is still pending.`
    : `Payment ${ref} cancelled. Day ${payment.day} is still pending.`, 'info');
}

/** Records which UPI app the user opened. This is a log entry only: it never completes a day. */
async function markAppOpened(ref, appId) {
  const payment = state.payments.find((p) => p.ref === ref);
  if (!payment || payment.status !== 'pending') return;
  const updated = { ...payment, appOpenedAt: new Date().toISOString(), appOpenedVia: appId, updatedAt: new Date().toISOString() };
  try {
    await store.putPayment(updated);
    Object.assign(payment, updated);
    renderPayments();
    // Show the "opened" status in the dialog if it is still open for this payment.
    const dlg = $('#payment-dialog');
    if (dlg.open && dlg.dataset.ref === ref) renderDialogFor(payment.day);
  } catch {
    // Opening the app still works without the log entry, so stay quiet.
  }
}

/* ---------- payment dialog ---------- */

function qrSvg(text) {
  // qrcode-generator is loaded as a classic script and exposes a global qrcode().
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 6, margin: 4, scalable: true });
}

/** Account details block with copy buttons. Full numbers are copied only on request. */
function accountDetailsHtml(a) {
  const copy = (value, label) => `<button class="btn ghost small" type="button" data-copy-value="${escapeHtml(value)}" data-label="${label}">Copy</button>`;
  return `
    <dl class="details">
      <dt>Account holder</dt><dd>${escapeHtml(a.holderName)}</dd>
      <dt>Bank</dt><dd>${escapeHtml(a.bankName)} · ${a.accountType === 'current' ? 'Current' : 'Savings'}</dd>
      ${a.accountNumber ? `<dt>Account number</dt><dd><span class="mono">${maskAccountNumber(a.accountNumber)}</span> ${copy(a.accountNumber, 'Account number copied')}</dd>` : ''}
      ${a.ifsc ? `<dt>IFSC</dt><dd><span class="mono">${escapeHtml(a.ifsc)}</span> ${copy(a.ifsc, 'IFSC copied')}</dd>` : ''}
      <dt>UPI ID</dt><dd><span class="mono">${escapeHtml(a.upiId || 'Not added')}</span> ${a.upiId ? copy(a.upiId, 'UPI ID copied') : ''}</dd>
    </dl>`;
}

/** Bank-transfer details are shown separately from UPI; no app prefill is assumed. */
function bankTransferDetailsHtml(accounts) {
  const bankAccounts = accounts.filter((a) => a.accountNumber && a.ifsc);
  if (!bankAccounts.length) return '';
  const copy = (value, label) => `<button class="btn ghost small" type="button" data-copy-value="${escapeHtml(value)}" data-label="${label}">Copy</button>`;
  return `<section class="card settings-card" aria-label="Bank transfer details">
    <h3>Bank transfer</h3>
    <p class="muted small">Use these details in your banking app. Automatic bank-app prefill is not available here.</p>
    ${bankAccounts.map((a) => `<dl class="details">
      <dt>Bank</dt><dd>${escapeHtml(a.bankName)}</dd>
      <dt>Account holder</dt><dd>${escapeHtml(a.holderName)}</dd>
      <dt>Account number</dt><dd><span class="mono">${maskAccountNumber(a.accountNumber)}</span> ${copy(a.accountNumber, 'Account number copied')}</dd>
      <dt>IFSC</dt><dd><span class="mono">${escapeHtml(a.ifsc)}</span> ${copy(a.ifsc, 'IFSC copied')}</dd>
      <dt>Account type</dt><dd>${a.accountType === 'current' ? 'Current' : 'Savings'}</dd>
    </dl>`).join('')}
  </section>`;
}

/** Buttons that open each UPI app with the payment details filled in. */
function appButtonsHtml(payment) {
  const params = {
    vpa: payment.payeeVpa,
    name: payment.payeeName,
    amount: payment.amount,
    ref: payment.ref,
    note: `Savings Day ${payment.day}`,
  };
  return `
    <div class="app-grid" role="group" aria-label="Open a UPI app to pay">
      ${UPI_APPS.map((app) => `<a class="app-link" href="${escapeHtml(buildAppLink(app.id, params))}"
          data-open-app="${app.id}" data-ref="${escapeHtml(payment.ref)}">${escapeHtml(app.label)}</a>`).join('')}
    </div>
    <p class="muted small">The app may not be installed. If nothing opens, use "Any UPI app" or copy the UPI ID above. Pay the exact amount and keep the reference in the note.</p>`;
}

function renderDialogFor(day, error = '', selectedAccountId = null) {
  const dlg = $('#payment-dialog');
  const payment = pendingPaymentForDay(day);
  dlg.dataset.day = day;
  dlg.dataset.ref = payment ? payment.ref : '';
  const body = $('#payment-body');
  const summary = `
    <div class="deposit-summary">
      <div><span class="label">Savings day</span><strong>Day ${day}</strong></div>
      <div><span class="label">Amount</span><strong>${formatINR(day)}</strong></div>
    </div>`;

  if (!payment) {
    const accounts = getAccounts();
    const chosen = chooseAccountFor(selectedAccountId);
    if (accounts.length === 0) {
      body.innerHTML = `
        <h2 id="payment-title">Pay Day ${day} by UPI</h2>
        ${summary}
        <p class="error" role="alert">Add a bank account in Settings first.</p>
        <div class="dialog-actions">
          <a class="btn ghost" href="#settings" data-close-link>Go to Settings</a>
          <button class="btn" type="button" data-close>Close</button>
        </div>`;
      return;
    }
    body.innerHTML = `
      <h2 id="payment-title">Pay Day ${day} by UPI</h2>
      ${summary}
      <label>Receiving account
        <select id="payment-account" aria-label="Receiving bank account">
          ${accounts.map((a) => `<option value="${a.id}" ${chosen && a.id === chosen.id ? 'selected' : ''}>
            ${escapeHtml(a.bankName)} · ${escapeHtml(a.holderName)}${a.isDefault ? ' (default)' : ''}</option>`).join('')}
        </select>
      </label>
      ${chosen ? accountDetailsHtml(chosen) : ''}
      ${bankTransferDetailsHtml(accounts)}
      ${chosen && !canReceiveUpi(chosen)
        ? '<p class="error" role="alert">This account has no UPI ID. Add one in Settings, or choose another account.</p>'
        : ''}
      <p class="muted small">Only mark a day complete after its payment appears in your bank statement and you match it. Opening a payment app does not complete the day.</p>
      <p class="error" role="alert">${escapeHtml(error)}</p>
      <div class="dialog-actions">
        <button class="btn ghost" type="button" data-close>Close</button>
        <button class="btn" type="button" data-pay-now ${chosen && canReceiveUpi(chosen) ? '' : 'disabled'}>Create payment</button>
      </div>`;
    return;
  }

  const experience = resolvedExperience(getUpiSettings());
  const params = {
    vpa: payment.payeeVpa,
    name: payment.payeeName,
    amount: payment.amount,
    ref: payment.ref,
    note: `Savings Day ${payment.day}`,
  };
  const qrArea = experience === 'qr'
    ? `<div class="qr-box" role="img" aria-label="UPI QR code for ${formatINR(payment.amount)} to ${escapeHtml(payment.payeeVpa)}">${qrSvg(buildUpiLink(params))}</div>`
    : '';
  const opened = payment.appOpenedAt
    ? `<p class="status-line"><span class="dot-live" aria-hidden="true"></span> Opened ${escapeHtml(formatOpenedVia(payment.appOpenedVia))}. Awaiting verification in your bank statement.</p>`
    : '';

  body.innerHTML = `
    <h2 id="payment-title">Pay Day ${payment.day}</h2>
    ${summary}
    <dl class="details">
      <dt>Pay to</dt><dd>${escapeHtml(payment.payeeName)}${payment.payeeBank ? ` · ${escapeHtml(payment.payeeBank)}` : ''}</dd>
      <dt>UPI ID</dt><dd><span class="mono">${escapeHtml(payment.payeeVpa)}</span> <button class="btn ghost small" type="button" data-copy-value="${escapeHtml(payment.payeeVpa)}" data-label="UPI ID copied">Copy</button></dd>
      ${payment.payeeMaskedAccount ? `<dt>Account</dt><dd class="mono">${escapeHtml(payment.payeeMaskedAccount)}</dd>` : ''}
      <dt>Reference</dt><dd><code>${escapeHtml(payment.ref)}</code></dd>
    </dl>
    ${opened}
    ${qrArea}
    ${appButtonsHtml(payment)}
    <p class="error" role="alert">${escapeHtml(error)}</p>
    <div class="dialog-actions">
      <button class="btn ghost" type="button" data-copy="${escapeHtml(payment.ref)}">Copy reference</button>
      <button class="btn ghost" type="button" data-failed="${escapeHtml(payment.ref)}">Mark failed</button>
      <button class="btn ghost danger-text" type="button" data-cancel-payment="${escapeHtml(payment.ref)}">Cancel payment</button>
      <button class="btn ghost" type="button" data-find>View history</button>
      <button class="btn" type="button" data-close>Close</button>
    </div>`;
}

function formatOpenedVia(appId) {
  const app = UPI_APPS.find((a) => a.id === appId);
  return app && app.id !== 'any' ? `in ${app.label}` : 'in a UPI app';
}

export function openPaymentDialog(day) {
  const dlg = $('#payment-dialog');
  renderDialogFor(day);
  if (dlg.open) dlg.close();
  dlg.showModal();
}

async function onPayNow(day) {
  const select = $('#payment-account');
  const accountId = select ? select.value : null;
  try {
    await createOrReusePayment(day, accountId);
    renderDialogFor(day);
    renderPayments();
    hooks.refresh();
  } catch (err) {
    renderDialogFor(day, err.message, accountId);
  }
}

function bindPaymentEvents() {
  const dlg = $('#payment-dialog');
  // Changing the account in the dialog shows that account's details straight away.
  dlg.addEventListener('change', (e) => {
    if (e.target.id === 'payment-account') renderDialogFor(Number(dlg.dataset.day), '', e.target.value);
  });
  dlg.addEventListener('click', async (e) => {
    const t = e.target.closest('button, a');
    if (!t) return;
    const dayNo = Number(dlg.dataset.day);
    if (t.hasAttribute('data-close')) dlg.close();
    else if (t.hasAttribute('data-close-link')) dlg.close();
    else if (t.hasAttribute('data-pay-now')) onPayNow(dayNo);
    else if (t.hasAttribute('data-find')) { dlg.close(); location.hash = '#payments'; }
    else if (t.hasAttribute('data-open-app')) markAppOpened(t.dataset.ref, t.dataset.openApp); // link still opens
    else if (t.dataset.copyValue !== undefined) copyText(t.dataset.copyValue, t.dataset.label);
    else if (t.dataset.copy !== undefined) copyRef(t.dataset.copy);
    else if (t.dataset.failed !== undefined) setPaymentStatus(t.dataset.failed, 'failed');
    else if (t.dataset.cancelPayment !== undefined) setPaymentStatus(t.dataset.cancelPayment, 'cancelled');
  });

  $('#payments-filter').addEventListener('change', (e) => { state.filter = e.target.value; renderPayments(); });
  $('#payments-body').addEventListener('click', (e) => {
    const show = e.target.closest('[data-show]');
    const cancel = e.target.closest('[data-cancel]');
    if (show) openPaymentDialog(Number(show.dataset.show));
    if (cancel) setPaymentStatus(cancel.dataset.cancel, 'cancelled');
  });
  // When the user returns from a UPI app, refresh the status text.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') renderPayments();
  });

  $('#upi-form').addEventListener('submit', saveUpiSettings);
  $('#statement-file').addEventListener('change', onStatementFile);
  $('#map-apply').addEventListener('click', applyMapping);
  $('#match-list').addEventListener('click', (e) => {
    const confirm = e.target.closest('[data-confirm]');
    const dismiss = e.target.closest('[data-dismiss]');
    if (confirm) confirmMatch(confirm.dataset.confirm);
    if (dismiss) { state.suggestions = state.suggestions.filter((s) => s.payment.ref !== dismiss.dataset.dismiss); renderMatches(); }
  });
}

async function copyRef(ref) {
  await copyText(ref, 'Reference copied');
}

/* ---------- payment history ---------- */

export function renderPayments() {
  const filter = state.filter;
  const rows = state.payments
    .filter((p) => filter === 'all' || p.status === filter)
    .sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
  const pendingCount = state.payments.filter((p) => p.status === 'pending').length;

  $('#payments-count').textContent = `${state.payments.length} payment${state.payments.length === 1 ? '' : 's'} · ${pendingCount} pending`;
  $('#payments-body').innerHTML = rows.map((p) => `<tr>
      <td>${p.day}</td>
      <td>${formatINR(p.amount)}</td>
      <td><code>${escapeHtml(p.ref)}</code></td>
      <td>${escapeHtml(p.gateway)}</td>
      <td>${escapeHtml(p.method)}</td>
      <td>${escapeHtml(p.createdDate)}</td>
      <td>${STATUS_LABEL[p.status] || escapeHtml(p.status)}</td>
      <td class="row-actions">${p.status === 'pending'
        ? `<button class="btn ghost small" type="button" data-show="${p.day}">Show</button>
           <button class="btn ghost small danger-text" type="button" data-cancel="${escapeHtml(p.ref)}">Cancel</button>`
        : ''}</td>
    </tr>`).join('');
  $('#payments-empty').hidden = rows.length > 0;
  $('#payments-empty').textContent = state.payments.length === 0
    ? 'No UPI payments yet. Choose a pending day and select "Pay by UPI".'
    : 'No payments with this status.';
}

/* ---------- bank statement reconciliation ---------- */

function fillSelect(select, headers, index) {
  select.innerHTML = `<option value="">Choose column</option>${headers
    .map((h, i) => `<option value="${i}" ${i === index ? 'selected' : ''}>${escapeHtml(h || `Column ${i + 1}`)}</option>`)
    .join('')}`;
}

async function onStatementFile(e) {
  const file = e.target.files[0];
  e.target.value = '';
  const status = $('#statement-status');
  state.suggestions = [];
  renderMatches();
  if (!file) return;
  if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') {
    status.textContent = 'Please choose a CSV statement exported from your bank.';
    return;
  }
  const rows = parseCsv(await file.text());
  if (rows.length < 2) {
    status.textContent = 'This file has no transaction rows.';
    return;
  }
  state.statement = { rows, headers: rows[0] };
  const guess = detectColumns(rows[0]);
  fillSelect($('#map-date'), rows[0], guess.date);
  fillSelect($('#map-desc'), rows[0], guess.description);
  fillSelect($('#map-credit'), rows[0], guess.credit);
  $('#map-card').hidden = false;
  status.textContent = `Read ${rows.length - 1} rows. Check the column mapping, then find matches.`;
}

function applyMapping() {
  const status = $('#statement-status');
  if (!state.statement) return;
  const raw = { date: $('#map-date').value, description: $('#map-desc').value, credit: $('#map-credit').value };
  if (raw.date === '' || raw.description === '' || raw.credit === '') {
    status.textContent = 'Choose the date, narration and credit columns.';
    return;
  }
  const mapping = { date: Number(raw.date), description: Number(raw.description), credit: Number(raw.credit) };
  const parsed = parseStatement(state.statement.rows, mapping);
  const used = new Set(state.bankLines.map((b) => b.fingerprint));
  const open = state.payments.filter((p) => p.status === 'pending');
  state.suggestions = suggestMatches(open, parsed.credits, used);

  const parts = [`${parsed.credits.length} credits read`, `${parsed.skipped} non-credit rows skipped`];
  if (parsed.errors.length) parts.push(`${parsed.errors.length} rows with unreadable dates`);
  status.textContent = `${parts.join(' · ')}. ${state.suggestions.length} possible match${state.suggestions.length === 1 ? '' : 'es'}.`;
  renderMatches();
}

function renderMatches() {
  const list = $('#match-list');
  if (!state.suggestions.length) {
    list.innerHTML = '';
    return;
  }
  list.innerHTML = state.suggestions.map(({ payment, credit, strength }) => `
    <li class="match-item">
      <div>
        <strong>Day ${payment.day} · ${formatINR(payment.amount)}</strong>
        <div class="muted small">Bank: ${escapeHtml(credit.date)} · ${escapeHtml(credit.description.slice(0, 80))}</div>
        <div class="small ${strength === 'strong' ? '' : 'warn-text'}">${strength === 'strong'
          ? 'Reference found in the bank narration.'
          : 'Amount and date match, but the reference is not in the narration. Check before confirming.'}</div>
      </div>
      <div class="row-actions">
        <button class="btn ghost small" type="button" data-dismiss="${escapeHtml(payment.ref)}">Dismiss</button>
        <button class="btn small" type="button" data-confirm="${escapeHtml(payment.ref)}">Confirm match</button>
      </div>
    </li>`).join('');
}

async function confirmMatch(ref) {
  const item = state.suggestions.find((s) => s.payment.ref === ref);
  if (!item) return;
  const { payment, credit } = item;
  const now = new Date().toISOString();
  const updated = {
    ...payment,
    status: 'matched',
    updatedAt: now,
    matchedAt: now,
    bankDate: credit.date,
    bankDescription: credit.description.slice(0, 200),
  };
  const bankLine = { fingerprint: credit.fingerprint, usedBy: ref, date: credit.date, amount: credit.amount, matchedAt: now };
  try {
    await hooks.completeDay({
      day: payment.day,
      date: credit.date,
      note: `Verified UPI payment ${ref}`,
      source: 'upi-verified',
      reference: ref,
      commit: { payment: updated, bankLine },
    });
  } catch (err) {
    hooks.toast(err.message, 'error');
    return;
  }
  Object.assign(payment, updated);
  state.bankLines.push(bankLine);
  state.suggestions = state.suggestions.filter((s) => s.payment.ref !== ref && s.credit.fingerprint !== credit.fingerprint);
  renderMatches();
  renderPayments();
  hooks.refresh();
  hooks.toast(`Day ${payment.day} verified and added to your savings`);
}

/** Called after the app reloads data from storage (reset or backup import). */
export async function reloadPayments() {
  await loadPayments();
  state.suggestions = [];
  renderMatches();
  renderPayments();
}


