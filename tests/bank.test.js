import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as B from '../js/bank.js';

const good = {
  holderName: 'Sid Sharma',
  bankName: 'HDFC Bank',
  accountNumber: '50100123456789',
  accountNumberConfirm: '50100123456789',
  ifsc: 'HDFC0001234',
  accountType: 'savings',
  upiId: 'siddharth@okhdfcbank',
};

test('a complete, matching account passes validation', () => {
  const r = B.validateBankAccount(good);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.value.ifsc, 'HDFC0001234');
});

test('account numbers must be 9 to 18 digits and must match the confirmation', () => {
  assert.equal(B.isValidAccountNumber('123456789'), true);
  assert.equal(B.isValidAccountNumber('123456789012345678'), true);
  assert.equal(B.isValidAccountNumber('12345678'), false);
  assert.equal(B.isValidAccountNumber('1234567890123456789'), false);
  assert.equal(B.isValidAccountNumber('12345abc9'), false);
  // Spaces and dashes are tidied up before checking.
  assert.equal(B.isValidAccountNumber('5010 0123-4567 89'), true);

  const mismatch = B.validateBankAccount({ ...good, accountNumberConfirm: '50100123456780' });
  assert.equal(mismatch.ok, false);
  assert.ok(mismatch.errors.accountNumberConfirm);
});

test('IFSC codes follow the 4 letters, 0, 6 characters format and are case-insensitive', () => {
  assert.equal(B.isValidIfsc('HDFC0001234'), true);
  assert.equal(B.isValidIfsc('hdfc0001234'), true, 'lower case is accepted and normalised');
  assert.equal(B.isValidIfsc('HDFC1001234'), false, 'fifth character must be 0');
  assert.equal(B.isValidIfsc('HDF0001234'), false, 'bank code must be 4 letters');
  assert.equal(B.isValidIfsc('HDFC000123'), false, 'too short');
  const r = B.validateBankAccount({ ...good, ifsc: ' sbin0000123 ' });
  assert.equal(r.ok, true);
  assert.equal(r.value.ifsc, 'SBIN0000123');
});

test('an account needs a UPI ID or an account number with IFSC', () => {
  const upiOnly = B.validateBankAccount({ ...good, accountNumber: '', accountNumberConfirm: '', ifsc: '' });
  assert.equal(upiOnly.ok, true, 'UPI-only account is fine');

  const nothing = B.validateBankAccount({ ...good, accountNumber: '', accountNumberConfirm: '', ifsc: '', upiId: '' });
  assert.equal(nothing.ok, false);
  assert.ok(nothing.errors.upiId);

  const ifscWithoutNumber = B.validateBankAccount({ ...good, accountNumber: '', accountNumberConfirm: '' });
  assert.ok(ifscWithoutNumber.errors.accountNumber, 'IFSC alone is not enough');
});

test('account type must be savings or current, and UPI IDs are checked', () => {
  assert.equal(B.validateBankAccount({ ...good, accountType: 'fixed' }).ok, false);
  assert.equal(B.validateBankAccount({ ...good, accountType: 'current' }).ok, true);
  assert.ok(B.validateBankAccount({ ...good, upiId: 'not-a-upi' }).errors.upiId);
});

test('the same account cannot be saved twice, but editing it again is fine', () => {
  const existing = [{ id: 'a1', ...good, accountNumber: good.accountNumber, ifsc: good.ifsc }];
  const dupe = B.validateBankAccount(good, { existing });
  assert.match(dupe.errors.accountNumber, /already saved/);
  const editSelf = B.validateBankAccount(good, { existing, editingId: 'a1' });
  assert.equal(editSelf.ok, true);
});

test('masking shows only the last four digits', () => {
  assert.equal(B.maskAccountNumber('50100123456789'), '••••••6789');
  assert.equal(B.maskAccountNumber('1234'), '••••');
  assert.equal(B.maskAccountNumber(''), '••••');
});

test('holder and bank names have length limits', () => {
  assert.ok(B.validateBankAccount({ ...good, holderName: 'A' }).errors.holderName);
  assert.ok(B.validateBankAccount({ ...good, bankName: '' }).errors.bankName);
});

const acc = (id, extra = {}) => ({
  id, holderName: 'Sid', bankName: 'Bank', accountNumber: '', ifsc: '', accountType: 'savings',
  upiId: `${id}@okaxis`, isDefault: false, createdAt: `2026-01-0${id.length}`, updatedAt: '', ...extra,
});

test('setting a default leaves exactly one default', () => {
  const list = [acc('a', { isDefault: true }), acc('bb'), acc('ccc')];
  const next = B.setDefaultAccount(list, 'ccc');
  assert.deepEqual(next.map((a) => a.isDefault), [false, false, true]);
});

test('removing the default promotes the oldest remaining account', () => {
  const list = [
    acc('a', { isDefault: true, createdAt: '2026-03-01' }),
    acc('bb', { createdAt: '2026-02-01' }),
    acc('ccc', { createdAt: '2026-01-01' }),
  ];
  const next = B.removeAccount(list, 'a');
  assert.equal(next.length, 2);
  assert.equal(next.filter((a) => a.isDefault).length, 1);
  assert.equal(next.find((a) => a.isDefault).id, 'ccc');
  assert.deepEqual(B.removeAccount([acc('x', { isDefault: true })], 'x'), []);
});

test('payments go to the requested account if it can take UPI, else the default, else the first usable', () => {
  const noUpi = acc('nope', { upiId: '', accountNumber: '50100123456789', ifsc: 'HDFC0001234' });
  const list = [acc('one'), acc('two', { isDefault: true }), noUpi];
  assert.equal(B.chooseAccount(list, 'one').id, 'one');
  assert.equal(B.chooseAccount(list, 'nope').id, 'two', 'an account without UPI is never chosen');
  assert.equal(B.chooseAccount(list, null).id, 'two');
  assert.equal(B.chooseAccount([noUpi], null), null);
  assert.equal(B.chooseAccount([], null), null);
});

test('the old single UPI setting is moved into an account, and nothing is moved when it is empty', () => {
  const moved = B.accountFromLegacySettings({ vpa: 'me@okaxis', name: 'Sid Sharma', experience: 'app' }, 'legacy1', '2026-02-01T00:00:00.000Z');
  assert.equal(moved.upiId, 'me@okaxis');
  assert.equal(moved.holderName, 'Sid Sharma');
  assert.equal(moved.isDefault, true);
  assert.equal(B.accountFromLegacySettings({ vpa: '', name: '' }, 'x'), null);
  assert.equal(B.accountFromLegacySettings(null, 'x'), null);
});

test('accounts from a backup are validated, bad ones are reported, and exactly one default remains', () => {
  const r = B.validateAccountsList([
    { id: 'a', ...good, isDefault: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
    { id: 'b', ...good, holderName: 'Asha Rao', upiId: 'asha@ybl', accountNumber: '', ifsc: '', isDefault: true },
    { id: 'c', holderName: 'Bad', bankName: 'Bank', accountType: 'savings', upiId: 'nope' },
  ]);
  assert.equal(r.ok, false);
  assert.equal(r.accounts.length, 2, 'only valid entries are kept');
  assert.equal(r.accounts.filter((a) => a.isDefault).length, 1, 'two defaults become one');
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /Bank account 3/);
});

test('no password, PIN, OTP or card field is ever read from an account form', () => {
  const r = B.validateBankAccount({ ...good, upiPin: '1234', password: 'secret', otp: '999999', cardNumber: '4111' });
  assert.deepEqual(Object.keys(r.value).sort(), ['accountNumber', 'accountType', 'bankName', 'holderName', 'ifsc', 'upiId']);
});

test('UPI-only account does not require bank name, holder name or account type', () => {
  const r = B.validateBankAccount({ holderName: '', bankName: '', accountNumber: '', accountNumberConfirm: '', ifsc: '', accountType: '', upiId: 'sid@okaxis' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.value.upiId, 'sid@okaxis');
  assert.equal(r.value.accountNumber, '');
});

test('bank-transfer-only account is valid without a UPI ID', () => {
  const r = B.validateBankAccount({ ...good, upiId: '' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.value.upiId, '');
});

test('bank transfer requires a valid account number, IFSC, holder and bank name', () => {
  const r = B.validateBankAccount({ ...good, upiId: '' , holderName: '', bankName: '' });
  assert.equal(r.ok, false);
  assert.ok(r.errors.holderName);
  assert.ok(r.errors.bankName);
});
