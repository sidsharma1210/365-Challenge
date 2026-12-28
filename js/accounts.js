/**
 * Bank accounts: the saved receiving accounts shown in Settings and used by payments.
 * Rules live in bank.js (tested); this file handles storage and the screen.
 */
import { escapeHtml } from './logic.js';
import * as store from './storage.js';
import {
  validateBankAccount, maskAccountNumber, setDefaultAccount, removeAccount,
  chooseAccount, canReceiveUpi, accountFromLegacySettings, validateAccountsList,
} from './bank.js';

const MIGRATED_KEY = 'bankAccountsMigrated';
const LEGACY_UPI_KEY = 'upiSettings';
const FIELDS = ['holderName', 'bankName', 'accountNumber', 'accountNumberConfirm', 'ifsc', 'accountType', 'upiId'];

let accounts = [];
let hooks = null;
const $ = (sel) => document.querySelector(sel);

/* ---------- state ---------- */

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `acc_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function sortAccounts(list) {
  return [...list].sort((a, b) => (b.isDefault - a.isDefault) || a.createdAt.localeCompare(b.createdAt));
}

/**
 * Loads accounts from IndexedDB. On first run after upgrading, moves the old single
 * "receiving UPI ID" setting into an account. The old setting is kept, not deleted.
 */
export async function loadAccounts() {
  accounts = sortAccounts(await store.getAllBankAccounts());
  if (!localStorage.getItem(MIGRATED_KEY)) {
    if (accounts.length === 0) {
      let legacy = null;
      try { legacy = JSON.parse(localStorage.getItem(LEGACY_UPI_KEY) || 'null'); } catch { legacy = null; }
      const migrated = accountFromLegacySettings(legacy, newId());
      if (migrated) {
        await store.putBankAccount(migrated);
        accounts = [migrated];
      }
    }
    localStorage.setItem(MIGRATED_KEY, '1');
  }
}

export const getAccounts = () => accounts.map((a) => ({ ...a }));
export const getAccount = (id) => accounts.find((a) => a.id === id) || null;

/** Account to pay into: the requested one if usable, else the default (see bank.js). */
export const chooseAccountFor = (preferredId = null) => chooseAccount(accounts, preferredId);

/** Accounts for the JSON backup. These hold account numbers, so the backup file must stay private. */
export const accountsForBackup = () => accounts.map((a) => ({ ...a }));

/** Checks the bankAccounts list in a backup file. A missing list is fine (older backups). */
export function validateBackupAccounts(list) {
  if (list === undefined) return { ok: true, errors: [] };
  const check = validateAccountsList(list);
  return { ok: check.ok, errors: check.errors };
}

/** Restores accounts from a validated backup. Replaces the saved list in one transaction. */
export async function replaceAccountsFromBackup(list) {
  const check = validateAccountsList(list);
  if (!check.ok) throw new Error(check.errors[0]);
  await store.replaceBankAccounts(check.accounts);
  accounts = sortAccounts(check.accounts);
}

/* ---------- clipboard ---------- */

export async function copyText(value, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(value);
    hooks?.toast(label);
  } catch {
    hooks?.toast('Could not copy. Select the text and copy it manually.', 'error');
  }
}

/* ---------- form ---------- */

function readForm() {
  return Object.fromEntries(FIELDS.map((f) => [f, $(`#acc-${kebab(f)}`).value]));
}

function kebab(name) {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

function showErrors(errors) {
  for (const f of FIELDS) {
    const el = document.querySelector(`[data-err="${f}"]`);
    if (el) el.textContent = errors[f] || '';
  }
}

function resetForm() {
  $('#account-form').reset();
  $('#acc-id').value = '';
  $('#account-form-title').textContent = 'Add a bank account';
  $('#acc-save-bank').textContent = 'Save bank details';
  $('#acc-save-upi').textContent = 'Save UPI details';
  $('#acc-cancel').hidden = true;
  $('#acc-account-type').value = 'savings';
  showErrors({});
  $('#acc-form-error').textContent = '';
}

function startEdit(id) {
  const a = getAccount(id);
  if (!a) return;
  resetForm();
  $('#acc-id').value = a.id;
  $('#acc-holder-name').value = a.holderName;
  $('#acc-bank-name').value = a.bankName;
  $('#acc-account-number').value = a.accountNumber;
  $('#acc-account-number-confirm').value = a.accountNumber;
  $('#acc-ifsc').value = a.ifsc;
  $('#acc-account-type').value = a.accountType;
  $('#acc-upi-id').value = a.upiId;
  $('#account-form-title').textContent = 'Edit payment details';
  $('#acc-save-bank').textContent = 'Update bank details';
  $('#acc-save-upi').textContent = 'Update UPI details';
  $('#acc-cancel').hidden = false;
  $('#account-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#acc-holder-name').focus();
}

async function saveAccount(e) {
  e.preventDefault();
  const editingId = $('#acc-id').value || null;
  const previous = editingId ? getAccount(editingId) : null;
  const raw = readForm();
  // Each button saves only its own payment method. Keep the other saved method unchanged when editing.
  const method = e.submitter?.dataset.method || (raw.upiId && !raw.accountNumber ? 'upi' : 'bank');
  const input = method === 'upi'
    ? { holderName: previous?.holderName || '', bankName: previous?.bankName || '', accountNumber: previous?.accountNumber || '', accountNumberConfirm: previous?.accountNumber || '', ifsc: previous?.ifsc || '', accountType: previous?.accountType || 'savings', upiId: raw.upiId }
    : { ...raw, upiId: previous?.upiId || '' };
  const check = validateBankAccount(input, { existing: accounts, editingId });
  if (method === 'bank' && !raw.accountNumber.trim()) check.errors.accountNumber = 'Enter your bank account number to save bank details.';
  if (method === 'upi' && !raw.upiId.trim()) check.errors.upiId = 'Enter your UPI ID to save UPI details.';
  check.ok = Object.keys(check.errors).length === 0;
  showErrors(check.errors);
  if (!check.ok) {
    $('#acc-form-error').textContent = 'Please fix the highlighted fields.';
    return;
  }
  $('#acc-form-error').textContent = '';
  const now = new Date().toISOString();
  const record = {
    id: editingId || newId(),
    ...check.value,
    isDefault: previous ? previous.isDefault : accounts.length === 0,
    createdAt: previous ? previous.createdAt : now,
    updatedAt: now,
  };
  try {
    await store.putBankAccount(record);
  } catch {
    $('#acc-form-error').textContent = 'Could not save. Check that browser storage is available.';
    return;
  }
  accounts = sortAccounts(accounts.filter((a) => a.id !== record.id).concat(record));
  resetForm();
  renderAccounts();
  hooks.toast(editingId ? 'Bank account updated' : 'Bank account added');
}

/* ---------- list ---------- */

async function makeDefault(id) {
  const next = setDefaultAccount(accounts, id);
  const changed = next.filter((a, i) => a.isDefault !== accounts[i].isDefault);
  try {
    for (const a of changed) await store.putBankAccount({ ...a, updatedAt: new Date().toISOString() });
  } catch {
    hooks.toast('Could not change the default account.', 'error');
    return;
  }
  accounts = sortAccounts(next);
  renderAccounts();
  hooks.toast('Default payment account updated');
}

async function deleteAccount(id) {
  const a = getAccount(id);
  if (!a) return;
  const ok = await hooks.confirmAction({
    title: `Delete ${a.bankName}?`,
    message: 'This removes the account from this device. Past payments keep the account details they were made with.',
    confirmLabel: 'Delete account',
    danger: true,
  });
  if (!ok) return;
  const next = removeAccount(accounts, id);
  try {
    await store.deleteBankAccountRecord(id);
    // If the default was deleted, save the newly promoted default too.
    for (const b of next) {
      const before = getAccount(b.id);
      if (before && before.isDefault !== b.isDefault) await store.putBankAccount({ ...b, updatedAt: new Date().toISOString() });
    }
  } catch {
    hooks.toast('Could not delete the account. Nothing was changed.', 'error');
    await loadAccounts();
    renderAccounts();
    return;
  }
  accounts = sortAccounts(next);
  renderAccounts();
  hooks.toast('Bank account deleted', 'info');
}

function accountCard(a) {
  const upiOk = canReceiveUpi(a);
  return `
    <article class="account-card ${a.isDefault ? 'is-default' : ''}">
      <header class="account-head">
        <div>
          <strong>${escapeHtml(a.bankName || (upiOk ? 'UPI account' : 'Bank account'))}</strong>
          <div class="muted small">${escapeHtml(a.holderName || 'Name not added')}${a.accountNumber ? ` · ${a.accountType === 'current' ? 'Current' : 'Savings'}` : ''}</div>
        </div>
        ${a.isDefault ? '<span class="chip">Default</span>' : ''}
      </header>
      <dl class="account-fields">
        <dt>Account</dt>
        <dd>${a.accountNumber
          ? `<span class="mono">${maskAccountNumber(a.accountNumber)}</span>
             <button class="btn ghost small" type="button" data-act="copy" data-value="${escapeHtml(a.accountNumber)}" data-label="Account number copied">Copy</button>`
          : '<span class="muted">Not added</span>'}</dd>
        <dt>IFSC</dt>
        <dd>${a.ifsc
          ? `<span class="mono">${escapeHtml(a.ifsc)}</span>
             <button class="btn ghost small" type="button" data-act="copy" data-value="${escapeHtml(a.ifsc)}" data-label="IFSC copied">Copy</button>`
          : '<span class="muted">Not added</span>'}</dd>
        <dt>UPI ID</dt>
        <dd>${upiOk
          ? `<span class="mono">${escapeHtml(a.upiId)}</span>
             <button class="btn ghost small" type="button" data-act="copy" data-value="${escapeHtml(a.upiId)}" data-label="UPI ID copied">Copy</button>`
          : '<span class="muted">Not added. Add one to pay by UPI apps.</span>'}</dd>
      </dl>
      <div class="row-actions wrap">
        ${a.isDefault ? '' : `<button class="btn ghost small" type="button" data-act="default" data-id="${a.id}">Make default</button>`}
        <button class="btn ghost small" type="button" data-act="edit" data-id="${a.id}">Edit</button>
        <button class="btn ghost small danger-text" type="button" data-act="delete" data-id="${a.id}">Delete</button>
      </div>
    </article>`;
}

export function renderAccounts() {
  const list = $('#account-list');
  list.innerHTML = accounts.map(accountCard).join('');
  $('#account-empty').hidden = accounts.length > 0;
  $('#account-count').textContent = accounts.length
    ? `${accounts.length} saved account${accounts.length === 1 ? '' : 's'}`
    : 'No accounts saved yet';
}

/* ---------- setup ---------- */

export function initAccounts(h) {
  hooks = h;
  $('#account-form').addEventListener('submit', saveAccount);
  $('#acc-cancel').addEventListener('click', resetForm);
  $('#account-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const { act, id } = btn.dataset;
    if (act === 'copy') copyText(btn.dataset.value, btn.dataset.label);
    if (act === 'edit') startEdit(id);
    if (act === 'default') makeDefault(id);
    if (act === 'delete') deleteAccount(id);
  });
  renderAccounts();
  resetForm();
}
