/**
 * IndexedDB persistence. Deposits are keyed by day number, so a day can exist only once.
 * Version 2 adds payments (manual UPI transactions) and bankLines (statement credits already used).
 */

const DB_NAME = '365-days-challenge';
const DB_VERSION = 2;
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('deposits')) {
          db.createObjectStore('deposits', { keyPath: 'day' });
        }
        if (!db.objectStoreNames.contains('undoneLog')) {
          db.createObjectStore('undoneLog', { keyPath: 'id', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('payments')) {
          db.createObjectStore('payments', { keyPath: 'ref' });
        }
        if (!db.objectStoreNames.contains('bankLines')) {
          db.createObjectStore('bankLines', { keyPath: 'fingerprint' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
  }
  return dbPromise;
}

async function request(storeName, mode, action) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const req = action(tx.objectStore(storeName));
    let result;
    if (req) req.onsuccess = () => { result = req.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const getAllDeposits = () => request('deposits', 'readonly', (s) => s.getAll());
export const putDeposit = (record) => request('deposits', 'readwrite', (s) => s.put(record));
export const deleteDeposit = (day) => request('deposits', 'readwrite', (s) => s.delete(day));
export const addUndone = (entry) => request('undoneLog', 'readwrite', (s) => s.add(entry));
export const getUndoneLog = () => request('undoneLog', 'readonly', (s) => s.getAll());
export const getAllPayments = () => request('payments', 'readonly', (s) => s.getAll());
export const putPayment = (payment) => request('payments', 'readwrite', (s) => s.put(payment));
export const getAllBankLines = () => request('bankLines', 'readonly', (s) => s.getAll());

/**
 * Completes a day from a verified bank match, in one transaction. Checks that the day is
 * still free, that the payment is still pending, and that the bank line is unused. If any
 * check fails, nothing is written.
 */
export function commitMatch({ deposit, payment, bankLine }) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(['deposits', 'payments', 'bankLines'], 'readwrite');
    const dep = tx.objectStore('deposits');
    const pay = tx.objectStore('payments');
    const bl = tx.objectStore('bankLines');
    let failure = null;
    const fail = (message) => {
      failure = new Error(message);
      tx.abort();
    };

    const getDeposit = dep.get(deposit.day);
    getDeposit.onsuccess = () => {
      if (getDeposit.result) return fail(`Day ${deposit.day} is already completed.`);
      const getPayment = pay.get(payment.ref);
      getPayment.onsuccess = () => {
        if (!getPayment.result || getPayment.result.status !== 'pending') {
          return fail('This payment is no longer pending.');
        }
        const getLine = bl.get(bankLine.fingerprint);
        getLine.onsuccess = () => {
          if (getLine.result) return fail('This bank transaction was already used for another deposit.');
          dep.put(deposit);
          pay.put(payment);
          bl.put(bankLine);
        };
      };
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(failure || new Error('Could not save. Check that browser storage is available.'));
    tx.onabort = () => reject(failure || new Error('Could not save. Check that browser storage is available.'));
  }));
}

/** Atomically completes a day after the user manually confirms they sent the UPI payment. */
export function commitPaymentDone({ deposit, payment }) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(['deposits', 'payments'], 'readwrite');
    const dep = tx.objectStore('deposits');
    const pay = tx.objectStore('payments');
    let failure = null;
    const fail = (message) => { failure = new Error(message); tx.abort(); };
    const getDeposit = dep.get(deposit.day);
    getDeposit.onsuccess = () => {
      if (getDeposit.result) return fail(`Day ${deposit.day} is already completed.`);
      const getPayment = pay.get(payment.ref);
      getPayment.onsuccess = () => {
        if (!getPayment.result || getPayment.result.status !== 'pending') return fail('This payment is no longer pending.');
        dep.put(deposit);
        pay.put(payment);
      };
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(failure || tx.error || new Error('Could not save.'));
    tx.onabort = () => reject(failure || tx.error || new Error('Could not save.'));
  }));
}

/** Atomically replaces all deposits, the undo log, payments and used bank lines. */
export async function replaceAll(deposits, undoneLog, payments = [], bankLines = []) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['deposits', 'undoneLog', 'payments', 'bankLines'], 'readwrite');
    const dep = tx.objectStore('deposits');
    const log = tx.objectStore('undoneLog');
    const pay = tx.objectStore('payments');
    const bl = tx.objectStore('bankLines');
    dep.clear();
    log.clear();
    pay.clear();
    bl.clear();
    deposits.forEach((r) => dep.put(r));
    undoneLog.forEach((e) => log.add(e));
    payments.forEach((p) => pay.put(p));
    bankLines.forEach((b) => bl.put(b));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
