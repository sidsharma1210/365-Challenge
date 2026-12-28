import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAppLink, buildUpiLink, UPI_APPS } from '../js/upi.js';

const params = { vpa: 'sid@okhdfcbank', name: 'Sid Sharma', amount: 200, ref: '365D200K7Q2MX', note: 'Savings Day 200' };

test('every named UPI app has its own deep-link scheme, plus a generic option', () => {
  const ids = UPI_APPS.map((a) => a.id);
  assert.deepEqual(ids, ['gpay', 'phonepe', 'paytm', 'bhim', 'any']);
  assert.equal(new Set(UPI_APPS.map((a) => a.scheme)).size, UPI_APPS.length, 'schemes are distinct');
});

test('each app link carries the same payment details, encoded, with no raw spaces', () => {
  for (const app of UPI_APPS) {
    const link = buildAppLink(app.id, params);
    assert.ok(link.startsWith(`${app.scheme}?`), `${app.label} uses its own scheme`);
    assert.ok(link.includes('pa=sid%40okhdfcbank'), 'payee UPI ID is encoded');
    assert.ok(link.includes('pn=Sid%20Sharma'));
    assert.ok(link.includes('am=200'));
    assert.ok(link.includes('tr=365D200K7Q2MX'), 'reference is included for matching');
    assert.ok(link.includes('cu=INR'));
    assert.ok(!/\s/.test(link));
  }
});

test('the generic link is the standard upi:// link, so Android lists installed UPI apps', () => {
  assert.equal(buildAppLink('any', params).split('?')[0], 'upi://pay');
  assert.ok(buildUpiLink(params).startsWith('upi://pay?pa='));
});

test('unknown app ids produce no link instead of a broken one', () => {
  assert.equal(buildAppLink('unknown-wallet', params), null);
});

test('payee names with ampersands or symbols cannot break the link', () => {
  const link = buildAppLink('gpay', { ...params, name: 'Ravi & Sons #1' });
  assert.ok(link.includes('pn=Ravi%20%26%20Sons%20%231'));
  // The link must not contain an unescaped & inside the name.
  const pn = new URL(link.replace(/^tez:/, 'https:')).searchParams.get('pn');
  assert.equal(pn, 'Ravi & Sons #1');
});
