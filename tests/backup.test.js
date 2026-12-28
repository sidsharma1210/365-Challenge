import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateImport, TOTAL_GOAL, DATA_VERSION, APP_NAME, READABLE_VERSIONS } from '../js/logic.js';
import { validatePayments } from '../js/upi.js';

const deposit = (day) => ({ day, date: '2026-02-01', timestamp: '2026-02-01T09:00:00.000Z', note: '' });
const base = (version, extra = {}) => ({
  app: '365-days-savings-challenge',
  version,
  deposits: [deposit(1), deposit(2), deposit(3)],
  undoneLog: [],
  ...extra,
});

test('the app name and data version are the new ones, and old backups stay readable', () => {
  assert.equal(APP_NAME, '365 Challenge');
  assert.equal(DATA_VERSION, 2);
  assert.deepEqual(READABLE_VERSIONS, [1, 2]);
});

test('a version 1 backup from the old app still imports', () => {
  const r = validateImport(base(1));
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.records.length, 3);
});

test('a version 2 backup imports', () => {
  assert.equal(validateImport(base(2)).ok, true);
});

test('a backup from a newer, unknown version is refused without changing anything', () => {
  const r = validateImport(base(3));
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /different version/);
  assert.deepEqual(r.records, []);
});

test('a backup for another app is refused', () => {
  const r = validateImport({ ...base(2), app: 'something-else' });
  assert.equal(r.ok, false);
});

test('duplicate days and totals over the goal are refused', () => {
  assert.equal(validateImport({ ...base(2), deposits: [deposit(4), deposit(4)] }).ok, false);
  const big = Array.from({ length: 365 }, (_, i) => deposit(i + 1)).concat([]);
  assert.equal(validateImport({ ...base(2), deposits: big }).ok, true, 'exactly the full goal is allowed');
  assert.equal(TOTAL_GOAL, 66795);
});

test('payments from a backup must have a valid reference, amount equal to the day, and a known status', () => {
  const good = { ref: '365D5ABCDEF', day: 5, amount: 5, status: 'pending' };
  assert.equal(validatePayments([good]).ok, true);
  assert.equal(validatePayments([{ ...good, amount: 6 }]).ok, false);
  assert.equal(validatePayments([{ ...good, status: 'completed' }]).ok, false, 'the removed self-confirmed status is refused');
  assert.equal(validatePayments([{ ...good, ref: 'bad ref' }]).ok, false);
});
