/**
 * IndexedDB persistence. Deposits are keyed by day number, so a day can exist only once.
 */

const DB_NAME = '365-days-challenge';
const DB_VERSION = 1;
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

/** Atomically replaces all deposits and the undo log (used by import and reset). */
export async function replaceAll(deposits, undoneLog) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['deposits', 'undoneLog'], 'readwrite');
    const dep = tx.objectStore('deposits');
    const log = tx.objectStore('undoneLog');
    dep.clear();
    log.clear();
    deposits.forEach((r) => dep.put(r));
    undoneLog.forEach((e) => log.add(e));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
