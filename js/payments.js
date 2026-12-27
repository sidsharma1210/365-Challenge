import { formatINR, escapeHtml, todayString } from './logic.js';
import {
  isValidUpiId, makePaymentRef, buildUpiLink, parseCsv, detectColumns,
  parseStatement, suggestMatches,
} from './upi.js';
import * as store from './storage.js';

const UPI_SETTINGS_KEY = 'upiSettings';
const METHOD_LABEL = 'UPI (manual reconciliation)';
const GATEWAY_LABEL = 'Manual UPI confirmation';
const STATUS_LABEL = {
  pending: 'Pending',
  matched: 'Verified (bank statement)',
  completed: 'Payment done (self-confirmed)',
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
    return { vpa: '', name: '', experience: 'auto', ...saved };
  } catch {
    return { vpa: '', name: '', experience: 'auto' };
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
  const s = getUpiSettings();
  $('#upi-vpa').value = s.vpa;
  $('#upi-name').value = s.name;
  $('#upi-experience').value = s.experience;
}

function saveUpiSettings(e) {
  e.preventDefault();
  const vpa = $('#upi-vpa').value.trim();
  const name = $('#upi-name').value.trim();
  const experience = $('#upi-experience').value;
  const error = $('#upi-error');
  if (!isValidUpiId(vpa)) {
    error.textContent = 'Enter a valid UPI ID, for example yourname@bank.';
    return;
  }
  if (name.length < 2 || name.length > 60) {
    error.textContent = 'Enter the account holder name as it appears on your bank account.';
    return;
  }
  error.textContent = '';
  localStorage.setItem(UPI_SETTINGS_KEY, JSON.stringify({ vpa, name, experience }));
  hooks.toast('Payment settings saved');
}

/* ---------- payment records ---------- */

function pendingPaymentForDay(day) {
  return state.payments.find((p) => p.day === day && p.status === 'pending') || null;
}

/** Reuses an open payment for the day, so repeated clicks never create duplicates. */
async function createOrReusePayment(day) {
  const existing = pendingPaymentForDay(day);
  if (existing) return existing;

  const s = getUpiSettings();
  if (!isValidUpiId(s.vpa)) throw new Error('Add your receiving UPI ID in Settings first.');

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
    payeeVpa: s.vpa,
    payeeName: s.name,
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

async function completePayment(ref) {
  const payment = state.payments.find((p) => p.ref === ref);
  if (!payment || payment.status !== 'pending') return;
  const now = new Date().toISOString();
  const updated = { ...payment, status: 'completed', updatedAt: now, completedAt: now };
  try {
    await hooks.completeDay({
      day: payment.day,
      date: todayString(),
      note: `UPI payment manually confirmed (${ref})`,
      source: 'upi-manual-confirmed',
      reference: ref,
      commit: { payment: updated },
    });
    Object.assign(payment, updated);
    const dlg = $('#payment-dialog');
    if (dlg.open && dlg.dataset.ref === ref) dlg.close();
    renderPayments();
    hooks.refresh();
    hooks.toast(`Payment marked done. Day ${payment.day} added to your savings.`);
  } catch (err) {
    hooks.toast(err.message, 'error');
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

function renderDialogFor(day, error = '') {
  const dlg = $('#payment-dialog');
  const payment = pendingPaymentForDay(day);
  dlg.dataset.day = day;
  dlg.dataset.ref = payment ? payment.ref : '';
  const s = getUpiSettings();
  const body = $('#payment-body');
  const summary = `
    <div class="deposit-summary">
      <div><span class="label">Savings day</span><strong>Day ${day}</strong></div>
      <div><span class="label">Amount</span><strong>${formatINR(day)}</strong></div>
    </div>`;

  if (!payment) {
    const configured = isValidUpiId(s.vpa);
    body.innerHTML = `
      <h2 id="payment-title">Pay Day ${day} by UPI</h2>
      ${summary}
      <dl class="details">
        <dt>Receiving name</dt><dd>${escapeHtml(s.name || 'Not set')}</dd>
        <dt>Receiving UPI ID</dt><dd>${escapeHtml(s.vpa || 'Not set')}</dd>
        <dt>Payment method</dt><dd>${METHOD_LABEL}</dd>
      </dl>
      <p class="muted small">After you complete the UPI transfer, return here and tap Payment Done.</p>
      ${configured ? '' : '<p class="error" role="alert">Add your receiving UPI ID in Settings first.</p>'}
      <p class="error" role="alert">${escapeHtml(error)}</p>
      <div class="dialog-actions">
        <button class="btn ghost" type="button" data-close>Close</button>
        <button class="btn" type="button" data-pay-now ${configured ? '' : 'disabled'}>Pay now</button>
      </div>`;
    return;
  }

  const link = buildUpiLink({
    vpa: payment.payeeVpa,
    name: payment.payeeName,
    amount: payment.amount,
    ref: payment.ref,
    note: `Savings Day ${payment.day}`,
  });
  const experience = resolvedExperience(s);
  const payArea = experience === 'app'
    ? `<a class="btn" href="${escapeHtml(link)}">Open in UPI app</a>`
    : `<div class="qr-box" role="img" aria-label="UPI QR code for ${formatINR(payment.amount)} to ${escapeHtml(payment.payeeVpa)}">${qrSvg(link)}</div>`;

  body.innerHTML = `
    <h2 id="payment-title">Pay Day ${payment.day}</h2>
    ${summary}
    <dl class="details">
      <dt>Pay to</dt><dd>${escapeHtml(payment.payeeName)} · ${escapeHtml(payment.payeeVpa)}</dd>
      <dt>Reference</dt><dd><code>${escapeHtml(payment.ref)}</code></dd>
    </dl>
    ${payArea}
    <p class="muted small">After sending ${formatINR(payment.amount)} in your UPI app, tap Payment Done below. This is your manual confirmation; the app cannot independently verify your bank transfer.</p>
    <p class="error" role="alert">${escapeHtml(error)}</p>
    <div class="dialog-actions">
      <button class="btn ghost" type="button" data-copy="${escapeHtml(payment.ref)}">Copy reference</button>
      <button class="btn ghost" type="button" data-failed="${escapeHtml(payment.ref)}">Mark failed</button>
      <button class="btn ghost danger-text" type="button" data-cancel-payment="${escapeHtml(payment.ref)}">Cancel payment</button>
      <button class="btn" type="button" data-payment-done="${escapeHtml(payment.ref)}">Payment Done</button>
      <button class="btn ghost" type="button" data-close>Close</button>
    </div>`;
}

export function openPaymentDialog(day) {
  const dlg = $('#payment-dialog');
  renderDialogFor(day);
  if (dlg.open) dlg.close();
  dlg.showModal();
}

async function onPayNow(day) {
  try {
    await createOrReusePayment(day);
    renderDialogFor(day);
    renderPayments();
    hooks.refresh();
  } catch (err) {
    renderDialogFor(day, err.message);
  }
}

function bindPaymentEvents() {
  const dlg = $('#payment-dialog');
  dlg.addEventListener('click', async (e) => {
    const t = e.target.closest('button, a');
    if (!t) return;
    const dayNo = Number(dlg.dataset.day);
    if (t.hasAttribute('data-close')) dlg.close();
    else if (t.hasAttribute('data-pay-now')) onPayNow(dayNo);
    else if (t.dataset.paymentDone !== undefined) completePayment(t.dataset.paymentDone);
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

  $('#upi-form').addEventListener('submit', saveUpiSettings);
}

async function copyRef(ref) {
  try {
    await navigator.clipboard.writeText(ref);
    hooks.toast('Reference copied');
  } catch {
    hooks.toast('Could not copy. Select the reference and copy it manually.', 'error');
  }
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


