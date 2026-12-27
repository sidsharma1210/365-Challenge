import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as U from '../js/upi.js';

const pending = (day, createdDate, ref = U.makePaymentRef(day, () => 0.5)) => ({
  ref, day, amount: day, status: 'pending', createdDate, createdAt: `${createdDate}T10:00:00.000Z`,
});
const credit = (date, amount, description) => ({
  date, amount, description, fingerprint: `${date}|${amount}|${U.normalizeForMatch(description)}|1`,
});

test('payment references are bank-safe, unique per day and contain the day number', () => {
  const ref = U.makePaymentRef(200, () => 0.99);
  assert.match(ref, /^365D200[A-Z0-9]{6}$/);
  assert.equal(U.makePaymentRef(200, () => 0.01), '365D200' + 'AAAAAA');
  assert.equal(U.makePaymentRef(7, () => 0.5).length, 11); // 365D7 + 6 characters
});

test('UPI IDs are validated', () => {
  assert.equal(U.isValidUpiId('siddharth@okaxis'), true);
  assert.equal(U.isValidUpiId('name.surname-1@ybl'), true);
  assert.equal(U.isValidUpiId('no-at-sign'), false);
  assert.equal(U.isValidUpiId('a@'), false);
  assert.equal(U.isValidUpiId(''), false);
});

test('UPI link carries the amount, payee, currency and reference, and is encoded', () => {
  const link = U.buildUpiLink({
    vpa: 'me@okaxis', name: 'Sid Sharma', amount: 200, ref: '365D200ABCDEF', note: 'Savings Day 200',
  });
  assert.ok(link.startsWith('upi://pay?pa=me%40okaxis'));
  assert.ok(link.includes('pn=Sid%20Sharma'));
  assert.ok(link.includes('am=200'));
  assert.ok(link.includes('cu=INR'));
  assert.ok(link.includes('tr=365D200ABCDEF'));
  assert.ok(!/\s/.test(link), 'no raw spaces in a deep link');
});

test('amount parsing accepts Indian formatting and rejects non-whole or zero amounts', () => {
  assert.equal(U.parseAmount('₹1,200'), 1200);
  assert.equal(U.parseAmount('200.00'), 200);
  assert.equal(U.parseAmount('0'), NaN);
  assert.equal(U.parseAmount('-5'), NaN);
  assert.equal(U.parseAmount(''), NaN);
  assert.equal(U.parseAmount('12.345'), NaN);
});

test('statement dates from common Indian bank formats become YYYY-MM-DD', () => {
  assert.equal(U.parseStatementDate('05/02/2026'), '2026-02-05');
  assert.equal(U.parseStatementDate('05-02-26'), '2026-02-05');
  assert.equal(U.parseStatementDate('05-Feb-2026'), '2026-02-05');
  assert.equal(U.parseStatementDate('05 Feb 2026'), '2026-02-05');
  assert.equal(U.parseStatementDate('2026-02-05'), '2026-02-05');
  assert.equal(U.parseStatementDate('31/02/2026'), null);
  assert.equal(U.parseStatementDate('not a date'), null);
});

test('CSV parser handles quoted commas, escaped quotes, CRLF and BOM', () => {
  const rows = U.parseCsv('\ufeffDate,Narration,Credit\r\n05/02/2026,"UPI/365D200ABC, Sid ""x""",200\r\n');
  assert.deepEqual(rows[0], ['Date', 'Narration', 'Credit']);
  assert.equal(rows[1][1], 'UPI/365D200ABC, Sid "x"');
  assert.equal(rows[1][2], '200');
  assert.equal(rows.length, 2);
});

test('column detection finds date, narration and credit, and never picks the debit column', () => {
  const found = U.detectColumns(['Txn Date', 'Narration', 'Withdrawal Amt', 'Deposit Amt', 'Balance']);
  assert.equal(found.date, 0);
  assert.equal(found.description, 1);
  assert.equal(found.credit, 3);
});

test('statement parsing keeps only credits and fingerprints repeated identical lines separately', () => {
  const rows = [
    ['Date', 'Narration', 'Credit'],
    ['05/02/2026', 'UPI/SALARY', '200'],
    ['05/02/2026', 'UPI/SALARY', '200'],
    ['06/02/2026', 'ATM WITHDRAWAL', ''],
    ['07/02/2026', 'INTEREST', '4.50'],
  ];
  const parsed = U.parseStatement(rows, { date: 0, description: 1, credit: 2 });
  assert.equal(parsed.credits.length, 2, 'the 200 line appears twice, and the 4.50 line is not a whole amount');
  assert.notEqual(parsed.credits[0].fingerprint, parsed.credits[1].fingerprint);
  assert.equal(parsed.skipped, 2);
});

test('a strong match needs the reference in the narration and an identical amount', () => {
  const p = pending(200, '2026-02-01');
  const cr = credit('2026-02-05', 200, `UPI/CR/${p.ref}/SID`);
  const out = U.suggestMatches([p], [cr]);
  assert.equal(out.length, 1);
  assert.equal(out[0].strength, 'strong');
});

test('a credit dated before the payment was created is never suggested', () => {
  const p = pending(200, '2026-02-10');
  const cr = credit('2026-02-05', 200, `UPI/${p.ref}`);
  assert.equal(U.suggestMatches([p], [cr]).length, 0);
});

test('amount must match exactly', () => {
  const p = pending(200, '2026-02-01');
  assert.equal(U.suggestMatches([p], [credit('2026-02-05', 201, `UPI/${p.ref}`)]).length, 0);
});

test('an unambiguous weak match is suggested, but never when two payments could claim one credit', () => {
  const a = pending(200, '2026-02-01', '365D200AAAAAA');
  const b = pending(200, '2026-02-01', '365D200BBBBBB');
  const onlyA = U.suggestMatches([a], [credit('2026-02-05', 200, 'UPI/SOMEONE')]);
  assert.equal(onlyA.length, 1);
  assert.equal(onlyA[0].strength, 'weak');

  const ambiguous = U.suggestMatches([a, b], [credit('2026-02-05', 200, 'UPI/SOMEONE')]);
  assert.equal(ambiguous.length, 0, 'two payments of 200 compete for one credit, so no guess');
});

test('a credit already used for a deposit is never suggested again (idempotent re-import)', () => {
  const p = pending(200, '2026-02-01');
  const cr = credit('2026-02-05', 200, `UPI/${p.ref}`);
  assert.equal(U.suggestMatches([p], [cr], new Set([cr.fingerprint])).length, 0);
});

test('each credit and each payment is used at most once across suggestions', () => {
  const a = pending(100, '2026-02-01', '365D100AAAAAA');
  const b = pending(100, '2026-02-01', '365D100BBBBBB');
  const credits = [
    credit('2026-02-05', 100, 'UPI/365D100AAAAAA'),
    credit('2026-02-06', 100, 'UPI/365D100BBBBBB'),
  ];
  const out = U.suggestMatches([a, b], credits);
  assert.equal(out.length, 2);
  assert.equal(new Set(out.map((s) => s.credit.fingerprint)).size, 2);
  assert.equal(new Set(out.map((s) => s.payment.ref)).size, 2);
});

test('payments that are not pending are ignored', () => {
  const p = { ...pending(200, '2026-02-01'), status: 'matched' };
  assert.equal(U.suggestMatches([p], [credit('2026-02-05', 200, `UPI/${p.ref}`)]).length, 0);
});

test('backup payments are validated: reference, amount equals day, known status', () => {
  const good = { ...pending(200, '2026-02-01'), status: 'matched' };
  assert.equal(U.validatePayments([good]).ok, true);
  assert.equal(U.validatePayments([{ ...good, amount: 999 }]).ok, false);
  assert.equal(U.validatePayments([{ ...good, status: 'paid?' }]).ok, false);
  assert.equal(U.validatePayments([{ ...good, ref: 'bad ref' }]).ok, false);
  assert.equal(U.validatePayments(undefined).ok, true, 'older backups have no payments list');
});

test('the vendored QR library produces an SVG for a UPI link', () => {
  const src = fs.readFileSync(new URL('../js/vendor/qrcode.js', import.meta.url), 'utf8');
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(`${src}\n;this.qrcode = qrcode;`, sandbox);
  const qr = sandbox.qrcode(0, 'M');
  qr.addData(U.buildUpiLink({ vpa: 'me@okaxis', name: 'Sid', amount: 200, ref: '365D200ABCDEF', note: 'x' }));
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 6, margin: 4, scalable: true });
  assert.match(svg, /^<svg/);
});
