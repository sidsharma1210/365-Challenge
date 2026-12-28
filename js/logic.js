/**
 * Pure business logic: no DOM or storage access, so it can be unit tested in Node.
 */

export const APP_ID = '365-days-savings-challenge';
export const DATA_VERSION = 2;
export const APP_NAME = '365 Challenge';
/** Backup versions this app can read. Version 1 has no bank accounts or payments. */
export const READABLE_VERSIONS = [1, 2];
export const TOTAL_DAYS = 365;
/** 1 + 2 + … + 365 = 365 × 366 ÷ 2 */
export const TOTAL_GOAL = (TOTAL_DAYS * (TOTAL_DAYS + 1)) / 2;
export const MAX_NOTE_LENGTH = 140;

export function isValidDay(day) {
  return Number.isInteger(day) && day >= 1 && day <= TOTAL_DAYS;
}

/** Accepts YYYY-MM-DD only and rejects impossible dates such as 2026-02-30. */
export function isValidDateString(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof value === 'string' ? value : '');
  if (!match) return false;
  const [y, m, d] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** Local calendar date as YYYY-MM-DD. */
export function todayString(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Indian digit grouping: ₹66,795 and ₹1,00,000. */
export function formatINR(amount) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

/** @param {{day:number}[]} records completed records (each amount equals its day) */
export function computeStats(records) {
  const completed = records.length;
  const totalDeposited = records.reduce((sum, r) => sum + r.day, 0);
  const days = records.map((r) => r.day);
  return {
    goal: TOTAL_GOAL,
    totalDeposited,
    remaining: TOTAL_GOAL - totalDeposited,
    completed,
    pending: TOTAL_DAYS - completed,
    progress: Math.round((totalDeposited / TOTAL_GOAL) * 1000) / 10,
    average: completed ? Math.round((totalDeposited / completed) * 100) / 100 : 0,
    highest: completed ? Math.max(...days) : null,
    lowest: completed ? Math.min(...days) : null,
  };
}

export function progressMessage(totalDeposited) {
  const pct = (totalDeposited / TOTAL_GOAL) * 100;
  if (pct >= 100) return "Congratulations! You've completed your challenge!";
  if (pct >= 75) return "You're almost there!";
  if (pct >= 25) return "You're making real progress!";
  if (pct > 0) return 'Great start! Keep going!';
  return 'Your journey starts here!';
}

/** Picks uniformly from pending days only. Returns null when none are pending. */
export function randomPendingDay(completedDays, rng = Math.random) {
  const pending = [];
  for (let d = 1; d <= TOTAL_DAYS; d++) {
    if (!completedDays.has(d)) pending.push(d);
  }
  if (pending.length === 0) return null;
  return pending[Math.floor(rng() * pending.length)];
}

/**
 * Validates a parsed backup file. Nothing is applied unless ok is true.
 * @returns {{ok:boolean, errors:string[], records:object[]}}
 */
export function validateImport(data) {
  if (!data || typeof data !== 'object') {
    return { ok: false, errors: ['The file is not a valid backup.'], records: [] };
  }
  const errors = [];
  if (data.app !== APP_ID) errors.push('This file was not created by this app.');
  // A missing version means the original format (version 1). Only an unknown version is refused.
  const version = data.version ?? 1;
  if (!READABLE_VERSIONS.includes(version)) errors.push('This backup was made by a different version of the app and cannot be read.');
  if (!Array.isArray(data.deposits)) errors.push('The backup has no deposits list.');
  if (errors.length) return { ok: false, errors, records: [] };

  const seen = new Set();
  const records = [];
  let total = 0;

  data.deposits.forEach((r, i) => {
    const label = `Record ${i + 1}`;
    if (!r || !isValidDay(r.day)) {
      errors.push(`${label}: day must be a whole number from 1 to ${TOTAL_DAYS}.`);
      return;
    }
    if (seen.has(r.day)) {
      errors.push(`${label}: Day ${r.day} appears more than once.`);
      return;
    }
    if (r.amount !== undefined && r.amount !== r.day) {
      errors.push(`${label}: amount must equal the day number.`);
      return;
    }
    if (!isValidDateString(r.date)) {
      errors.push(`${label}: deposit date is missing or invalid.`);
      return;
    }
    const note = typeof r.note === 'string' ? r.note.slice(0, MAX_NOTE_LENGTH) : '';
    const timestamp = typeof r.timestamp === 'string' ? r.timestamp : new Date().toISOString();
    seen.add(r.day);
    total += r.day;
    const source = typeof r.source === 'string' ? r.source : 'manual';
    const reference = typeof r.reference === 'string' ? r.reference : undefined;
    records.push({ day: r.day, date: r.date, timestamp, note, source, ...(reference ? { reference } : {}) });
  });

  if (total > TOTAL_GOAL) {
    errors.push(`Total ${formatINR(total)} exceeds the goal of ${formatINR(TOTAL_GOAL)}.`);
  }
  return { ok: errors.length === 0, errors, records };
}

/** CSV with spreadsheet-formula protection (cells starting with = + - @ are neutralised). */
export function toCsv(records) {
  const header = ['day', 'amount', 'deposit_date', 'recorded_at', 'note'];
  const cell = (value) => {
    let s = String(value ?? '');
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [...records]
    .sort((a, b) => a.day - b.day)
    .map((r) => [r.day, r.day, r.date, r.timestamp, r.note].map(cell).join(','));
  return [header.join(','), ...rows].join('\r\n');
}

export function buildReportHtml(records, generatedAt = new Date()) {
  const s = computeStats(records);
  const sorted = [...records].sort((a, b) => a.day - b.day);
  const lastDate = sorted.reduce((max, r) => (r.date > max ? r.date : max), '');
  const isComplete = s.completed === TOTAL_DAYS;
  const rows = sorted
    .map((r) => `<tr><td>${r.day}</td><td>${formatINR(r.day)}</td><td>${escapeHtml(r.date)}</td><td>${escapeHtml(r.note)}</td></tr>`)
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>365 Challenge Savings Report</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 40px; color: #0f1f1a; }
  h1 { color: #047857; margin-bottom: 4px; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin: 20px 0; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border-bottom: 1px solid #ddd; padding: 6px 8px; text-align: left; }
  @media print { body { margin: 16px; } }
</style>
</head>
<body>
<h1>365 Challenge: Savings Report</h1>
<p>${isComplete ? 'Challenge complete' : 'Progress report'} · generated ${escapeHtml(generatedAt.toLocaleString('en-IN'))}</p>
<div class="grid">
  <div>Goal: <strong>${formatINR(s.goal)}</strong></div>
  <div>Saved: <strong>${formatINR(s.totalDeposited)}</strong></div>
  <div>Remaining: <strong>${formatINR(s.remaining)}</strong></div>
  <div>Completed days: <strong>${s.completed} of ${TOTAL_DAYS}</strong></div>
  <div>Progress: <strong>${s.progress.toFixed(1)}%</strong></div>
  <div>Average deposit: <strong>${formatINR(s.average)}</strong></div>
  ${lastDate ? `<div>Latest deposit date: <strong>${escapeHtml(lastDate)}</strong></div>` : ''}
</div>
<table>
  <thead><tr><th>Day</th><th>Amount</th><th>Deposit date</th><th>Note</th></tr></thead>
  <tbody>${rows}</tbody>
</table>
</body>
</html>`;
}
