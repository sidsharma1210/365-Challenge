/**
 * Bank account rules: pure logic only (no DOM or storage), so it can be unit tested in Node.
 *
 * Privacy: this app stores account number, IFSC and UPI ID only. It never asks for or
 * stores UPI PINs, net banking passwords, card numbers or OTPs.
 */
import { isValidUpiId } from './upi.js';

export const ACCOUNT_TYPES = ['savings', 'current'];

const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;      // 4 letters, a literal 0, then 6 letters/digits
const ACCOUNT_NUMBER_RE = /^\d{9,18}$/;        // Indian bank account numbers are 9 to 18 digits

/** Trims and upper-cases an IFSC code so "hdfc0001234 " is accepted as HDFC0001234. */
export function normalizeIfsc(value) {
  return String(value ?? '').trim().toUpperCase();
}

export function isValidIfsc(value) {
  return IFSC_RE.test(normalizeIfsc(value));
}

/** Account numbers are digits only. Spaces and dashes are removed before checking. */
export function normalizeAccountNumber(value) {
  return String(value ?? '').replace(/[\s-]/g, '');
}

export function isValidAccountNumber(value) {
  return ACCOUNT_NUMBER_RE.test(normalizeAccountNumber(value));
}

/**
 * Shows only the last four digits, for example "••••••1234". Used everywhere on screen.
 * Full numbers are only shown in an input the user is editing, or copied on request.
 */
export function maskAccountNumber(value) {
  const digits = normalizeAccountNumber(value);
  if (digits.length < 5) return '••••';
  return `••••••${digits.slice(-4)}`;
}

/**
 * Validates an account form. Returns the cleaned values and one message per bad field.
 * Nothing is saved unless ok is true.
 *
 * @param {object} input raw form values
 * @param {object} [options]
 * @param {boolean} [options.requireConfirm=true] check the re-typed account number
 * @param {object[]} [options.existing=[]] saved accounts, to block duplicates
 * @param {string|null} [options.editingId=null] id of the account being edited
 */
export function validateBankAccount(input, { requireConfirm = true, existing = [], editingId = null } = {}) {
  const errors = {};
  const holderName = String(input.holderName ?? '').trim();
  const bankName = String(input.bankName ?? '').trim();
  const accountNumber = normalizeAccountNumber(input.accountNumber);
  const confirm = normalizeAccountNumber(input.accountNumberConfirm);
  const ifsc = normalizeIfsc(input.ifsc);
  const accountType = String(input.accountType ?? '').trim();
  const upiId = String(input.upiId ?? '').trim();
  const hasNumber = accountNumber !== '';

  const hasUpi = upiId !== '';
  

  if (holderName.length > 60 || (hasNumber && holderName.length < 2)) {
    errors.holderName = 'Enter the account holder name as it appears on the bank account (2 to 60 characters).';
  }
  if (bankName.length > 60 || (hasNumber && bankName.length < 2)) {
    errors.bankName = 'Enter the bank name (2 to 60 characters).';
  }
  if (accountType !== '' && !ACCOUNT_TYPES.includes(accountType)) {
    errors.accountType = 'Choose Savings or Current.';
  }

  if (hasNumber && !ACCOUNT_TYPES.includes(accountType)) {
    errors.accountType = 'Choose Savings or Current.';
  }
  if (hasNumber && !ACCOUNT_NUMBER_RE.test(accountNumber)) {
    errors.accountNumber = 'An account number has 9 to 18 digits.';
  }
  if (requireConfirm && hasNumber && confirm !== accountNumber) {
    errors.accountNumberConfirm = 'The account numbers do not match.';
  }
  if (hasNumber && !isValidIfsc(ifsc)) {
    errors.ifsc = 'An IFSC code looks like HDFC0001234: 4 letters, a 0, then 6 letters or digits.';
  }
  if (!hasNumber && ifsc !== '') {
    errors.accountNumber = 'Enter the account number that goes with this IFSC code.';
  }

  if (hasUpi && !isValidUpiId(upiId)) {
    errors.upiId = 'Enter a valid UPI ID, for example yourname@okaxis.';
  }
  if (!hasUpi && !hasNumber) {
    errors.upiId = 'Add a UPI ID, or a bank account number with IFSC. Payments need at least one.';
  }

  if (hasNumber && !errors.accountNumber && !errors.ifsc) {
    const duplicate = existing.find((a) => a.id !== editingId
      && normalizeAccountNumber(a.accountNumber) === accountNumber
      && normalizeIfsc(a.ifsc) === ifsc);
    if (duplicate) errors.accountNumber = 'This account is already saved.';
  }

  const value = {
    holderName,
    bankName,
    accountNumber: hasNumber ? accountNumber : '',
    ifsc: hasNumber ? ifsc : '',
    accountType: accountType || 'savings',
    upiId,
  };
  return { ok: Object.keys(errors).length === 0, errors, value };
}

/** True when this account can receive a UPI intent payment. */
export function canReceiveUpi(account) {
  return Boolean(account && isValidUpiId(account.upiId || ''));
}

/** Returns a new list where exactly one account is the default. Unknown ids are ignored. */
export function setDefaultAccount(accounts, id) {
  return accounts.map((a) => ({ ...a, isDefault: a.id === id }));
}

/**
 * Removes an account. If the default was removed, the oldest remaining account becomes
 * the default, so there is always one unless the list is empty.
 */
export function removeAccount(accounts, id) {
  const remaining = accounts.filter((a) => a.id !== id);
  if (remaining.length && !remaining.some((a) => a.isDefault)) {
    const oldest = [...remaining].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    return setDefaultAccount(remaining, oldest.id);
  }
  return remaining;
}

/**
 * Picks the account to pay into: the requested one if it can receive UPI, otherwise the
 * default, otherwise the first account that can receive UPI. Returns null if none can.
 */
export function chooseAccount(accounts, preferredId = null) {
  const usable = accounts.filter(canReceiveUpi);
  return usable.find((a) => a.id === preferredId)
    || usable.find((a) => a.isDefault)
    || usable[0]
    || null;
}

/**
 * Turns the old single "receiving UPI ID" setting into a bank account, so users who set
 * up payments before this version keep working. Returns null if there is nothing to move.
 */
export function accountFromLegacySettings(settings, id, now = new Date().toISOString()) {
  const vpa = String(settings?.vpa ?? '').trim();
  if (!isValidUpiId(vpa)) return null;
  const name = String(settings?.name ?? '').trim();
  return {
    id,
    holderName: name.length >= 2 ? name.slice(0, 60) : 'Account holder',
    bankName: 'Bank (add name)',
    accountNumber: '',
    ifsc: '',
    accountType: 'savings',
    upiId: vpa,
    isDefault: true,
    createdAt: now,
    updatedAt: now,
  };
}

/** Checks accounts read from a backup file. Bad entries are skipped and reported. */
export function validateAccountsList(list) {
  const errors = [];
  const valid = [];
  if (!Array.isArray(list)) return { ok: true, errors, accounts: [] };
  list.forEach((a, i) => {
    const label = `Bank account ${i + 1}`;
    if (!a || typeof a.id !== 'string' || a.id === '') {
      errors.push(`${label}: id is missing.`); return;
    }
    const check = validateBankAccount(a, { requireConfirm: false, existing: valid });
    if (!check.ok) {
      errors.push(`${label}: ${Object.values(check.errors)[0]}`); return;
    }
    valid.push({
      id: a.id,
      ...check.value,
      isDefault: a.isDefault === true,
      createdAt: typeof a.createdAt === 'string' ? a.createdAt : new Date().toISOString(),
      updatedAt: typeof a.updatedAt === 'string' ? a.updatedAt : new Date().toISOString(),
    });
  });
  // Exactly one default when any accounts exist.
  if (valid.length && !valid.some((a) => a.isDefault)) valid[0].isDefault = true;
  if (valid.filter((a) => a.isDefault).length > 1) {
    let first = true;
    for (const a of valid) { if (a.isDefault && !first) a.isDefault = false; if (a.isDefault) first = false; }
  }
  return { ok: errors.length === 0, errors, accounts: valid };
}
