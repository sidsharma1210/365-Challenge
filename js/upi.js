/**
 * Manual UPI mode: pure logic only (no DOM or storage), so it can be unit tested in Node.
 *
 * Money sent by UPI is not reported to this app. A payment only becomes a savings
 * deposit after the user confirms a matching credit in their bank statement.
 */

export const PAYMENT_STATUSES = ['pending', 'matched', 'failed', 'cancelled'];
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I/L, easier to read aloud

const UPI_ID_RE = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9.\-]{1,63}$/;

export function isValidUpiId(value) {
  return typeof value === 'string' && UPI_ID_RE.test(value.trim());
}

/**
 * Unique, bank-safe reference: letters and digits only, so banks keep it in the
 * narration. Example: 365D200K7Q2MX
 */
export function makePaymentRef(day, rand = Math.random) {
  let suffix = '';
  for (let i = 0; i < 6; i++) suffix += REF_ALPHABET[Math.floor(rand() * REF_ALPHABET.length)];
  return `365D${day}${suffix}`;
}

/** Upper-case, alphanumerics only. Used to find a reference inside a bank narration. */
export function normalizeForMatch(text) {
  return String(text ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * The payment parameters every UPI link shares. Amount is whole rupees, which is all
 * savings days use. Each value is URL-encoded, so spaces and symbols are safe.
 */
export function buildUpiQuery({ vpa, name, amount, ref, note }) {
  const enc = (v) => encodeURIComponent(String(v));
  return [
    `pa=${enc(vpa)}`,
    `pn=${enc(name)}`,
    `am=${enc(amount)}`,
    'cu=INR',
    `tn=${enc(note)}`,
    `tr=${enc(ref)}`,
  ].join('&');
}

/** Generic UPI deep link. Android shows the installed UPI apps to choose from. */
export function buildUpiLink(params) {
  return `upi://pay?${buildUpiQuery(params)}`;
}

/**
 * UPI apps the user can open directly. Each scheme is the app's own payment deep link.
 * The browser cannot tell which apps are installed. If the chosen app is missing, nothing
 * opens, so the UI always offers "Any UPI app" as well. Verify these on a real phone.
 */
export const UPI_APPS = [
  { id: 'gpay', label: 'Google Pay', scheme: 'tez://upi/pay' },
  { id: 'phonepe', label: 'PhonePe', scheme: 'phonepe://pay' },
  { id: 'paytm', label: 'Paytm', scheme: 'paytmmp://pay' },
  { id: 'bhim', label: 'BHIM', scheme: 'bhim://pay' },
  { id: 'any', label: 'Any UPI app', scheme: 'upi://pay' },
];

/** Deep link for one app from UPI_APPS, or null for an unknown app id. */
export function buildAppLink(appId, params) {
  const app = UPI_APPS.find((a) => a.id === appId);
  if (!app) return null;
  return `${app.scheme}?${buildUpiQuery(params)}`;
}

/** Rejects anything that is not a plain positive whole-rupee amount. */
export function parseAmount(value) {
  const cleaned = String(value ?? '').replace(/[₹,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return NaN;
  const n = Number(cleaned);
  return Number.isInteger(n) && n > 0 ? n : NaN;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function validYmd(y, m, d) {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
    ? `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    : null;
}

/**
 * Accepts common Indian bank statement date formats and returns YYYY-MM-DD, or null.
 * Handles 01/02/2026, 01-02-26, 01-Feb-2026, 2026-02-01, and "01 Feb 2026".
 */
export function parseStatementDate(value) {
  const s = String(value ?? '').trim();
  let m;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) return validYmd(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})$/.exec(s))) {
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return validYmd(year, +m[2], +m[1]); // Indian statements use day first
  }
  if ((m = /^(\d{1,2})[\s\-]([A-Za-z]{3})[a-z]*[\s\-,]*(\d{4}|\d{2})$/.exec(s))) {
    const month = MONTHS[m[2].toLowerCase()];
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return month ? validYmd(year, month, +m[1]) : null;
  }
  return null;
}

/** RFC 4180 style CSV parser: quoted fields, escaped quotes, CRLF or LF, BOM stripped. */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^\ufeff/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

/**
 * Guesses which columns hold the date, narration and credit amount from the header row.
 * The user can override every guess in the UI.
 */
export function detectColumns(headers) {
  const h = headers.map((x) => String(x).trim().toLowerCase());
  const find = (re, exclude = null) => h.findIndex((x) => re.test(x) && !(exclude && exclude.test(x)));
  return {
    date: find(/value date|txn date|transaction date|^date$|date/),
    description: find(/narration|description|particular|remark|details/),
    credit: find(/credit|deposit|\bcr\b|amount\s*\(?cr/, /debit|withdraw|\bdr\b/),
  };
}

/**
 * Turns parsed statement rows into credit transactions.
 * Each credit gets a fingerprint (date|amount|narration, plus an occurrence number) so
 * re-importing the same statement never counts a bank line twice.
 */
export function parseStatement(rows, mapping) {
  const [headerRow, ...body] = rows;
  const credits = [];
  const errors = [];
  const seen = new Map();
  let skipped = 0;

  body.forEach((row, i) => {
    const lineNo = i + 2;
    const amount = parseAmount(row[mapping.credit]);
    if (Number.isNaN(amount)) { skipped++; return; } // debit, blank, or non-amount row
    const date = parseStatementDate(row[mapping.date]);
    if (!date) { errors.push(`Line ${lineNo}: unrecognised date "${row[mapping.date] ?? ''}".`); return; }
    const description = String(row[mapping.description] ?? '').trim();
    const base = `${date}|${amount}|${normalizeForMatch(description)}`;
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    credits.push({ date, amount, description, fingerprint: `${base}|${occurrence}` });
  });

  return { credits, skipped, errors, headers: headerRow ?? [] };
}

/**
 * Suggests which pending payment each bank credit belongs to. Nothing is applied here;
 * the user confirms every suggestion.
 *
 * Strong: amount matches, the credit is on or after the payment was created, and the
 *         reference appears in the narration.
 * Weak:   amount and date match but the reference is missing. Shown only when there is
 *         exactly one candidate on each side, so it is never a guess between two payments.
 *
 * @param {object[]} payments   payments in status 'pending'
 * @param {object[]} credits    from parseStatement
 * @param {Set<string>} usedFingerprints bank lines already matched to a deposit
 */
export function suggestMatches(payments, credits, usedFingerprints = new Set()) {
  const open = payments.filter((p) => p.status === 'pending');
  const available = credits.filter((c) => !usedFingerprints.has(c.fingerprint));
  const suggestions = [];
  const takenPayments = new Set();
  const takenCredits = new Set();

  const eligible = (p, c) => p.amount === c.amount && c.date >= p.createdDate;

  // Pass 1: strong matches on reference.
  for (const p of open) {
    const ref = normalizeForMatch(p.ref);
    const hit = available.find((c) => !takenCredits.has(c.fingerprint) && eligible(p, c)
      && normalizeForMatch(c.description).includes(ref));
    if (hit) {
      takenPayments.add(p.ref);
      takenCredits.add(hit.fingerprint);
      suggestions.push({ payment: p, credit: hit, strength: 'strong' });
    }
  }

  // Pass 2: weak matches, only when unambiguous.
  for (const p of open) {
    if (takenPayments.has(p.ref)) continue;
    const candidates = available.filter((c) => !takenCredits.has(c.fingerprint) && eligible(p, c));
    if (candidates.length !== 1) continue;
    const credit = candidates[0];
    const otherClaimants = open.filter((q) => q !== p && !takenPayments.has(q.ref) && eligible(q, credit));
    if (otherClaimants.length === 0) {
      takenPayments.add(p.ref);
      takenCredits.add(credit.fingerprint);
      suggestions.push({ payment: p, credit, strength: 'weak' });
    }
  }

  return suggestions;
}

/** Checks payment records loaded from a backup file. */
export function validatePayments(list) {
  const errors = [];
  const valid = [];
  if (!Array.isArray(list)) return { ok: true, errors, payments: [] };
  list.forEach((p, i) => {
    const label = `Payment ${i + 1}`;
    if (!p || typeof p.ref !== 'string' || !/^365D\d{1,3}[A-Z0-9]{6}$/.test(p.ref)) {
      errors.push(`${label}: reference is invalid.`); return;
    }
    if (!Number.isInteger(p.day) || p.day < 1 || p.day > 365 || p.amount !== p.day) {
      errors.push(`${label}: amount must equal its savings day.`); return;
    }
    if (!PAYMENT_STATUSES.includes(p.status)) {
      errors.push(`${label}: unknown status.`); return;
    }
    valid.push(p);
  });
  return { ok: errors.length === 0, errors, payments: valid };
}
