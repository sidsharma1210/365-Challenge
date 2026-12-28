/*
 * Tests the real IndexedDB code in js/storage.js, using fake-indexeddb (an in-memory
 * IndexedDB that behaves like the browser one).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';

// Build a database exactly as the previous app version (v2) left it, with real data in it.
// Then open it with the current storage module, which must upgrade it without losing anything.
const DB = '365-days-challenge';
await new Promise((resolve, reject) => {
  const req = indexedDB.open(DB, 2);
  req.onupgradeneeded = () => {
    const db = req.result;
    db.createObjectStore('deposits', { keyPath: 'day' });
    db.createObjectStore('undoneLog', { keyPath: 'id', autoIncrement: true });
    db.createObjectStore('payments', { keyPath: 'ref' });
    db.createObjectStore('bankLines', { keyPath: 'fingerprint' });
  };
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction(['deposits', 'payments'], 'readwrite');
    tx.objectStore('deposits').put({ day: 1, date: '2026-01-01', timestamp: '2026-01-01T10:00:00.000Z', note: 'first', source: 'manual' });
    tx.objectStore('deposits').put({ day: 2, date: '2026-01-02', timestamp: '2026-01-02T10:00:00.000Z', note: '', source: 'manual' });
    tx.objectStore('payments').put({ ref: '365D9AAAAAA', day: 9, amount: 9, status: 'pending', createdAt: '2026-01-03T00:00:00Z', createdDate: '2026-01-03' });
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  };
  req.onerror = () => reject(req.error);
});

const S = await import('../js/storage.js');

test('an existing v2 database upgrades to v3 and keeps every deposit and payment', async () => {
  const deposits = await S.getAllDeposits();
  assert.deepEqual(deposits.map((d) => d.day).sort((a, b) => a - b), [1, 2], 'deposits survive the upgrade');
  assert.equal(deposits.find((d) => d.day === 1).note, 'first');

  const payments = await S.getAllPayments();
  assert.equal(payments.length, 1, 'pending payment survives the upgrade');
  assert.equal(payments[0].status, 'pending');

  // The new store exists and starts empty.
  assert.deepEqual(await S.getAllBankAccounts(), []);
});

test('bank accounts can be saved, updated, deleted and replaced', async () => {
  const account = { id: 'acc-1', holderName: 'Sid Sharma', bankName: 'HDFC Bank', accountNumber: '50100123456789', ifsc: 'HDFC0001234', accountType: 'savings', upiId: 'sid@okhdfcbank', isDefault: true, createdAt: 'x', updatedAt: 'x' };
  await S.putBankAccount(account);
  assert.equal((await S.getAllBankAccounts()).length, 1);

  await S.putBankAccount({ ...account, bankName: 'HDFC Bank Ltd' });
  assert.equal((await S.getAllBankAccounts())[0].bankName, 'HDFC Bank Ltd');

  await S.deleteBankAccountRecord('acc-1');
  assert.equal((await S.getAllBankAccounts()).length, 0);

  await S.replaceBankAccounts([{ ...account, id: 'r1' }, { ...account, id: 'r2', isDefault: false }]);
  assert.deepEqual((await S.getAllBankAccounts()).map((a) => a.id).sort(), ['r1', 'r2']);
  await S.replaceBankAccounts([]);
});

test('a bank line can complete only one deposit (duplicate transactions are refused)', async () => {
  const bankLine = { fingerprint: '2026-01-05|9|UPI/365D9AAAAAA|1', usedBy: '365D9AAAAAA', date: '2026-01-05', amount: 9, matchedAt: 'now' };
  const deposit = { day: 9, date: '2026-01-05', timestamp: 'now', note: '', source: 'upi-verified', reference: '365D9AAAAAA' };
  const payment = { ref: '365D9AAAAAA', day: 9, amount: 9, status: 'matched', createdAt: '2026-01-03T00:00:00Z', createdDate: '2026-01-03' };

  await S.commitMatch({ deposit, payment, bankLine });
  assert.equal((await S.getAllDeposits()).some((d) => d.day === 9), true);
  assert.equal((await S.getAllBankLines()).length, 1);

  // Same bank line for a different day: refused, and nothing is written.
  // The second payment must exist and be pending, as it would in the app.
  await S.putPayment({ ref: '365D10BBBBBB', day: 10, amount: 10, status: 'pending', createdAt: '2026-01-03T00:00:00Z', createdDate: '2026-01-03' });
  const before = (await S.getAllDeposits()).length;
  await assert.rejects(
    S.commitMatch({
      deposit: { ...deposit, day: 10 },
      payment: { ref: '365D10BBBBBB', day: 10, amount: 10, status: 'pending', createdAt: '2026-01-03T00:00:00Z', createdDate: '2026-01-03' },
      bankLine,
    }),
    /already used/,
  );
  assert.equal((await S.getAllDeposits()).length, before, 'no partial deposit was written');
});

test('a payment that is no longer pending cannot be matched again', async () => {
  await S.putPayment({ ref: '365D11CCCCCC', day: 11, amount: 11, status: 'cancelled', createdAt: '2026-01-03T00:00:00Z', createdDate: '2026-01-03' });
  await assert.rejects(
    S.commitMatch({
      deposit: { day: 11, date: '2026-01-05', timestamp: 'now', note: '', source: 'upi-verified' },
      payment: { ref: '365D11CCCCCC', day: 11, amount: 11, status: 'matched', createdAt: '2026-01-03T00:00:00Z', createdDate: '2026-01-03' },
      bankLine: { fingerprint: 'new-line-11', usedBy: '365D11CCCCCC', date: '2026-01-05', amount: 11 },
    }),
    /no longer pending/,
  );
  const lines = await S.getAllBankLines();
  assert.equal(lines.some((l) => l.fingerprint === 'new-line-11'), false, 'no bank line was recorded');
});

test('a day that is already completed cannot be matched again', async () => {
  await assert.rejects(
    S.commitMatch({
      deposit: { day: 1, date: '2026-01-06', timestamp: 'now', note: '', source: 'upi-verified' },
      payment: { ref: '365D1DDDDDDD', day: 1, amount: 1, status: 'matched', createdAt: '2026-01-03T00:00:00Z', createdDate: '2026-01-03' },
      bankLine: { fingerprint: 'line-day-1', usedBy: '365D1DDDDDDD', date: '2026-01-06', amount: 1 },
    }),
    /already completed/,
  );
});
