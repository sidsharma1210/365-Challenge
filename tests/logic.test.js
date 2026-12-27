import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/logic.js';

const rec = (day, date = '2026-01-01') => ({ day, date, timestamp: '2026-01-01T00:00:00.000Z', note: '' });
const allDays = () => Array.from({ length: 365 }, (_, i) => rec(i + 1));

test('goal equals 365 × 366 ÷ 2 = 66,795', () => {
  assert.equal(L.TOTAL_GOAL, 66795);
});

test('day numbers are validated as whole numbers from 1 to 365', () => {
  assert.equal(L.isValidDay(1), true);
  assert.equal(L.isValidDay(365), true);
  assert.equal(L.isValidDay(0), false);
  assert.equal(L.isValidDay(366), false);
  assert.equal(L.isValidDay(2.5), false);
  assert.equal(L.isValidDay('10'), false);
});

test('impossible calendar dates are rejected', () => {
  assert.equal(L.isValidDateString('2026-02-28'), true);
  assert.equal(L.isValidDateString('2026-02-30'), false);
  assert.equal(L.isValidDateString('2026-13-01'), false);
  assert.equal(L.isValidDateString('26-01-01'), false);
});

test('out-of-order scenario: 200, 10, 50 then undo 200', () => {
  const recs = [200, 10, 50].map((d) => rec(d));
  const s = L.computeStats(recs);
  assert.equal(s.totalDeposited, 260);
  assert.equal(s.completed, 3);
  assert.equal(s.pending, 362);
  assert.equal(s.remaining, 66795 - 260);

  const afterUndo = L.computeStats(recs.filter((r) => r.day !== 200));
  assert.equal(afterUndo.totalDeposited, 60);
  assert.equal(afterUndo.completed, 2);
});

test('empty state and progress rounding', () => {
  const s = L.computeStats([]);
  assert.equal(s.totalDeposited, 0);
  assert.equal(s.progress, 0);
  assert.equal(s.average, 0);
  assert.equal(s.highest, null);
  const one = L.computeStats([rec(1)]);
  assert.equal(one.progress, 0);
});

test('full completion reaches exactly the goal', () => {
  const s = L.computeStats(allDays());
  assert.equal(s.totalDeposited, 66795);
  assert.equal(s.remaining, 0);
  assert.equal(s.progress, 100);
  assert.equal(s.pending, 0);
  assert.equal(s.highest, 365);
  assert.equal(s.lowest, 1);
});

test('progress messages match the thresholds', () => {
  assert.equal(L.progressMessage(0), 'Your journey starts here!');
  assert.equal(L.progressMessage(1), 'Great start! Keep going!');
  assert.equal(L.progressMessage(L.TOTAL_GOAL * 0.5), "You're making real progress!");
  assert.equal(L.progressMessage(L.TOTAL_GOAL * 0.8), "You're almost there!");
  assert.equal(L.progressMessage(L.TOTAL_GOAL), "Congratulations! You've completed your challenge!");
});

test('random pick only ever returns pending days', () => {
  // Only days 7 and 365 are pending.
  const completed = new Set(Array.from({ length: 364 }, (_, i) => i + 1).filter((d) => d !== 7));
  const seen = new Set();
  for (const r of [0, 0.3, 0.5, 0.7, 0.99999]) {
    const pick = L.randomPendingDay(completed, () => r);
    assert.ok([7, 365].includes(pick), `picked completed day ${pick}`);
    seen.add(pick);
  }
  assert.deepEqual([...seen].sort((a, b) => a - b), [7, 365]);
});

test('random pick returns null when everything is complete', () => {
  const completed = new Set(allDays().map((r) => r.day));
  assert.equal(L.randomPendingDay(completed), null);
});

test('import accepts a valid backup', () => {
  const result = L.validateImport({ app: L.APP_ID, deposits: [rec(10), rec(200)] });
  assert.equal(result.ok, true);
  assert.equal(result.records.length, 2);
});

test('import rejects duplicate days, invalid days and wrong app', () => {
  const dup = L.validateImport({ app: L.APP_ID, deposits: [rec(10), rec(10)] });
  assert.equal(dup.ok, false);
  assert.match(dup.errors[0], /appears more than once/);

  const bad = L.validateImport({ app: L.APP_ID, deposits: [rec(400)] });
  assert.equal(bad.ok, false);

  const wrongApp = L.validateImport({ app: 'something-else', deposits: [] });
  assert.equal(wrongApp.ok, false);
});

test('import accepts the complete 365-day set', () => {
  const result = L.validateImport({ app: L.APP_ID, deposits: allDays() });
  assert.equal(result.ok, true);
});

test('import rejects an amount that does not equal its day', () => {
  const result = L.validateImport({ app: L.APP_ID, deposits: [{ ...rec(10), amount: 99 }] });
  assert.equal(result.ok, false);
});

test('CSV escapes commas, quotes and neutralises formulas', () => {
  const csv = L.toCsv([{ ...rec(5), note: '=HYPERLINK("x")' }, { ...rec(6), note: 'a, "b"' }]);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'day,amount,deposit_date,recorded_at,note');
  assert.match(lines[1], /'=HYPERLINK/);
  assert.match(lines[2], /"a, ""b"""$/);
});

test('amounts use Indian digit grouping', () => {
  assert.equal(L.formatINR(66795), '₹66,795');
  assert.equal(L.formatINR(100000), '₹1,00,000');
});

test('HTML escaping protects notes in the report', () => {
  const html = L.buildReportHtml([{ ...rec(3), note: '<script>x</script>' }]);
  assert.equal(html.includes('<script>x</script>'), false);
  assert.equal(html.includes('&lt;script&gt;'), true);
});
