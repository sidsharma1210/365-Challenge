import {
  TOTAL_DAYS, TOTAL_GOAL, MAX_NOTE_LENGTH, APP_ID, DATA_VERSION, APP_NAME,
  isValidDay, isValidDateString, todayString, computeStats, progressMessage,
  randomPendingDay, validateImport, formatINR, toCsv, buildReportHtml, escapeHtml,
} from './logic.js';
import * as store from './storage.js';
import { validatePayments } from './upi.js';
import * as pay from './payments.js';
import * as accounts from './accounts.js';

const LAST_BACKUP_KEY = 'lastBackupAt';
const THEME_KEY = 'theme';
const VIEWS = ['dashboard', 'pending', 'payments', 'completed', 'stats', 'settings'];
const VIEW_TITLES = {
  dashboard: 'Dashboard', pending: 'Pending Days', payments: 'Payment History',
  completed: 'Completed Deposits', stats: 'Statistics', settings: 'Settings',
};
const BACKUP_REMINDER_DAYS = 14;
const RING_RADIUS = 52;
const RING_CIRC = 2 * Math.PI * RING_RADIUS;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

const state = { records: new Map(), undoneLog: [] };
let pendingDay = null;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

/* ---------- helpers ---------- */

function toast(message, type = 'success') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 3800);
}

function sortedRecords() {
  return [...state.records.values()].sort((a, b) => a.day - b.day);
}

function completedSet() {
  return new Set(state.records.keys());
}

function formatDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatTimestamp(iso) {
  return new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

function showDialog(dlg) {
  if (dlg.open) dlg.close();
  dlg.showModal();
}

function downloadFile(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function confirmAction({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const dlg = $('#confirm-dialog');
    $('#confirm-title').textContent = title;
    $('#confirm-message').textContent = message;
    const ok = $('#confirm-ok');
    ok.textContent = confirmLabel;
    ok.classList.toggle('danger', danger);
    dlg.returnValue = '';
    dlg.onclose = () => resolve(dlg.returnValue === 'confirm');
    showDialog(dlg);
  });
}

/* ---------- theme ---------- */

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(THEME_KEY, theme);
}

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(saved || (prefersDark ? 'dark' : 'light'));
}

/* ---------- routing ---------- */

function route() {
  const requested = location.hash.slice(1) || 'dashboard';
  const current = VIEWS.includes(requested) ? requested : 'dashboard';
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== current;
  for (const link of $$('[data-nav]')) {
    if (link.dataset.nav === current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('#mobile-title').textContent = VIEW_TITLES[current];
  window.scrollTo({ top: 0 });
}

/* ---------- data operations ---------- */

async function loadFromDb() {
  const [deposits, undone] = await Promise.all([store.getAllDeposits(), store.getUndoneLog()]);
  await accounts.loadAccounts();
  state.records = new Map(deposits.map((r) => [r.day, r]));
  state.undoneLog = undone.sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
}

/**
 * Completes a day. Manual deposits pass no commit. UPI matches pass commit, so the deposit,
 * the payment status and the used bank line are written together or not at all.
 */
async function completeDay({ day, date, note = '', source = 'manual', reference = null, commit = null }) {
  if (!isValidDay(day)) throw new Error('That day number is not valid.');
  if (state.records.has(day)) throw new Error(`Day ${day} is already completed.`);
  if (!isValidDateString(date)) throw new Error('Please enter a valid date.');
  if (date > todayString()) throw new Error('The deposit date cannot be in the future.');
  const cleanNote = note.trim();
  if (cleanNote.length > MAX_NOTE_LENGTH) throw new Error(`Notes are limited to ${MAX_NOTE_LENGTH} characters.`);
  const total = [...state.records.values()].reduce((s, r) => s + r.day, 0);
  if (total + day > TOTAL_GOAL) throw new Error('This would exceed the savings goal.');

  const record = { day, date, timestamp: new Date().toISOString(), note: cleanNote, source, ...(reference ? { reference } : {}) };
  // Reserve the day synchronously so two rapid clicks cannot both complete it.
  state.records.set(day, record);
  try {
    if (commit) await store.commitMatch({ deposit: record, payment: commit.payment, bankLine: commit.bankLine });
    else await store.putDeposit(record);
  } catch (err) {
    state.records.delete(day);
    if (commit) throw err;
    throw new Error('Could not save. Check that browser storage is available.');
  }
}

async function quickSave(day) {
  try {
    await completeDay({ day, date: todayString() });
    toast(`Day ${day} saved for today`);
    refresh();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function undoDay(day) {
  const record = state.records.get(day);
  if (!record) return;
  const ok = await confirmAction({
    title: `Undo Day ${day}?`,
    message: `${formatINR(day)} will return to Pending Days and be removed from your total. A copy stays in the undo log.`,
    confirmLabel: 'Undo deposit',
    danger: true,
  });
  if (!ok) return;
  await store.deleteDeposit(day);
  await store.addUndone({ ...record, undoneAt: new Date().toISOString() });
  state.records.delete(day);
  state.undoneLog = await store.getUndoneLog();
  refresh();
  toast(`Day ${day} returned to Pending Days`, 'info');
}

function exportJson() {
  const payload = {
    app: APP_ID,
    version: DATA_VERSION,
    exportedAt: new Date().toISOString(),
    deposits: sortedRecords(),
    undoneLog: state.undoneLog.map(({ id, ...rest }) => rest),
    ...pay.paymentsForBackup(),
    // Contains account numbers. Keep this file private.
    bankAccounts: accounts.accountsForBackup(),
  };
  downloadFile(`365-days-backup-${todayString()}.json`, JSON.stringify(payload, null, 2), 'application/json');
  localStorage.setItem(LAST_BACKUP_KEY, new Date().toISOString());
  toast('Backup downloaded');
  refresh();
}

function exportCsv() {
  downloadFile(`365-days-deposits-${todayString()}.csv`, '\ufeff' + toCsv(sortedRecords()), 'text/csv;charset=utf-8');
}

function exportReport() {
  downloadFile('365-days-savings-report.html', buildReportHtml(sortedRecords()), 'text/html');
}

function showImportErrors(errors) {
  const status = $('#import-status');
  status.hidden = false;
  status.innerHTML = `<strong>Import rejected. Nothing was changed.</strong><ul>${errors
    .slice(0, 20)
    .map((e) => `<li>${escapeHtml(e)}</li>`)
    .join('')}</ul>`;
}

async function handleImport(file) {
  const status = $('#import-status');
  status.hidden = true;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    return showImportErrors(['The file is not valid JSON.']);
  }
  const result = validateImport(data);
  if (!result.ok) return showImportErrors(result.errors);

  const total = result.records.reduce((s, r) => s + r.day, 0);
  const ok = await confirmAction({
    title: 'Replace current data?',
    message: `This backup holds ${result.records.length} deposits totalling ${formatINR(total)}. It will replace everything saved on this device. Export your current data first if you need it.`,
    confirmLabel: 'Import and replace',
    danger: true,
  });
  if (!ok) return;

  const undone = Array.isArray(data.undoneLog)
    ? data.undoneLog.filter((e) => e && isValidDay(e.day)).map(({ id, ...rest }) => rest)
    : [];
  // Older backups have no payment or bank accounts. In that case keep what is on this device.
  const current = pay.paymentsForBackup();
  const payments = validatePayments(data.payments);
  if (!payments.ok) return showImportErrors(payments.errors);
  const hasPayments = Array.isArray(data.payments);
  const bankLines = Array.isArray(data.bankLines)
    ? data.bankLines.filter((b) => b && typeof b.fingerprint === 'string')
    : [];
  const hasBankLines = Array.isArray(data.bankLines);
  const accountCheck = accounts.validateBackupAccounts(data.bankAccounts);
  if (!accountCheck.ok) return showImportErrors(accountCheck.errors);

  await store.replaceAll(
    result.records,
    undone,
    hasPayments ? payments.payments : current.payments,
    hasBankLines ? bankLines : current.bankLines,
  );
  if (Array.isArray(data.bankAccounts)) await accounts.replaceAccountsFromBackup(data.bankAccounts);
  await loadFromDb();
  await pay.reloadPayments();
  accounts.renderAccounts();
  refresh();
  toast('Backup imported');
}

/* ---------- random pick ---------- */

function openDeposit(day, random = false) {
  if (state.records.has(day)) {
    toast(`Day ${day} is already completed.`, 'error');
    return;
  }
  pendingDay = day;
  const today = todayString();
  $('#deposit-title').textContent = random ? 'Random pick' : 'Complete a savings day';
  $('#deposit-day').textContent = `Day ${day}`;
  $('#deposit-amount').textContent = formatINR(day);
  $('#deposit-date').value = today;
  $('#deposit-date').max = today;
  $('#deposit-note').value = '';
  $('#deposit-error').textContent = '';
  $('#deposit-reroll').hidden = !random;
  showDialog($('#deposit-dialog'));
}

function pickRandom() {
  const day = randomPendingDay(completedSet());
  if (day === null) {
    toast('All days are complete. Congratulations!', 'info');
    return;
  }
  openDeposit(day, true);
}

/* ---------- rendering ---------- */

function renderDashboard() {
  const records = sortedRecords();
  const s = computeStats(records);
  $('#dash-total').textContent = formatINR(s.totalDeposited);
  $('#dash-goal').textContent = formatINR(TOTAL_GOAL);
  $('#dash-remaining').textContent = formatINR(s.remaining);
  $('#dash-completed').textContent = s.completed;
  $('#dash-pending').textContent = s.pending;
  $('#dash-average').textContent = formatINR(s.average);
  $('#dash-percent').textContent = `${s.progress.toFixed(1)}%`;
  $('#dash-message').textContent = progressMessage(s.totalDeposited);

  const ring = $('#ring-fill');
  ring.style.strokeDasharray = RING_CIRC;
  ring.style.strokeDashoffset = RING_CIRC * (1 - s.totalDeposited / TOTAL_GOAL);

  const isComplete = s.completed === TOTAL_DAYS;
  $('#completion-banner').hidden = !isComplete;
  if (isComplete) {
    const lastDate = records.reduce((max, r) => (r.date > max ? r.date : max), '');
    $('#completion-date').textContent = formatDate(lastDate);
  }
  $('#backup-banner').hidden = !backupReminderDue();

  const thisMonth = todayString().slice(0, 7);
  const monthTotal = records.filter((r) => r.date.startsWith(thisMonth)).reduce((sum, r) => sum + r.day, 0);
  $('#dash-month').textContent = formatINR(monthTotal);
  // Daily progress: has a deposit been recorded for today's date (in any day number)?
  const savedToday = records.some((r) => r.date === todayString());
  $('#dash-today').textContent = savedToday ? 'Saved ✓' : 'Not yet';
  $('#dash-recent').innerHTML = [...records].sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, 5)
    .map((r) => `<li class="recent-item">
      <span class="recent-dot" aria-hidden="true">✓</span>
      <div class="recent-main"><strong>Day ${r.day}</strong><span class="muted small">${formatDate(r.date)}${r.note ? ` · ${escapeHtml(r.note)}` : ''}</span></div>
      <span class="recent-amount">+${formatINR(r.day)}</span>
    </li>`).join('') || '<li class="muted small">No deposits yet. Complete a day to see it here.</li>';
}

function backupReminderDue() {
  if (state.records.size === 0) return false;
  const last = localStorage.getItem(LAST_BACKUP_KEY);
  return !last || Date.now() - Date.parse(last) > BACKUP_REMINDER_DAYS * 864e5;
}

function tileHtml(day) {
  const amount = formatINR(day);
  return `<article class="tile">
    <button class="tile-open" type="button" data-day="${day}" aria-label="Open Day ${day}, ${amount}">
      <span class="tile-day">Day ${day}</span>
      <span class="tile-amount">${amount}</span>
    </button>
    <button class="tile-quick" type="button" data-quick="${day}" aria-label="Save Day ${day} with today's date">Save today</button>
  </article>`;
}

function renderPending() {
  const done = completedSet();
  const search = $('#pending-search').value.trim();
  const order = $('#pending-sort').value;
  const min = Number($('#pending-min').value) || 1;
  const max = Number($('#pending-max').value) || TOTAL_DAYS;

  let days = [];
  for (let d = 1; d <= TOTAL_DAYS; d++) {
    if (!done.has(d)) days.push(d);
  }
  days = days.filter((d) => d >= min && d <= max && (!search || String(d).includes(search)));
  if (order === 'desc') days.reverse();

  const s = computeStats(sortedRecords());
  $('#pending-count').textContent = s.pending;
  $('#pending-value').textContent = formatINR(s.remaining);
  $('#pending-shown').textContent = `Showing ${days.length} of ${s.pending} pending days`;
  $('#pending-random').disabled = s.pending === 0;
  $('#pending-grid').innerHTML = days.map(tileHtml).join('');

  const empty = $('#pending-empty');
  empty.hidden = days.length > 0;
  empty.textContent = s.pending === 0
    ? 'Every day is complete. Well done!'
    : 'No pending days match your search or amount range.';
}

function renderCompleted() {
  const q = $('#completed-search').value.trim().toLowerCase();
  const [key, dir] = $('#completed-sort').value.split('-');
  const comparators = {
    day: (a, b) => a.day - b.day,
    amount: (a, b) => a.day - b.day,
    date: (a, b) => a.date.localeCompare(b.date) || a.day - b.day,
  };
  const cmp = comparators[key];
  const rows = sortedRecords()
    .filter((r) => !q || String(r.day).includes(q) || r.note.toLowerCase().includes(q))
    .sort((a, b) => (dir === 'desc' ? cmp(b, a) : cmp(a, b)));

  $('#completed-body').innerHTML = rows.map((r) => `<tr>
      <td>${r.day}</td>
      <td>${formatINR(r.day)}</td>
      <td>${formatDate(r.date)}</td>
      <td class="hide-sm">${escapeHtml(formatTimestamp(r.timestamp))}</td>
      <td class="hide-sm">${escapeHtml(r.note)}</td>
      <td class="row-actions">
        <button class="btn ghost small" type="button" data-view="${r.day}">Details</button>
        <button class="btn ghost small danger-text" type="button" data-undo="${r.day}">Undo</button>
      </td>
    </tr>`).join('');

  $('#completed-count').textContent = `${rows.length} shown · ${state.records.size} completed`;
  const empty = $('#completed-empty');
  empty.hidden = rows.length > 0;
  empty.textContent = state.records.size === 0
    ? 'No deposits yet. Complete a day from Pending Days and it will appear here.'
    : 'No deposits match your search.';

  $('#undo-log-list').innerHTML = state.undoneLog.length
    ? state.undoneLog.map((e) => `<li>Day ${e.day} (${formatINR(e.day)}), undone ${escapeHtml(formatTimestamp(e.undoneAt))}</li>`).join('')
    : '<li class="muted">Nothing has been undone.</li>';
  $('#undo-log').querySelector('summary').textContent = `Undo log (${state.undoneLog.length})`;
}

function renderLineChart(records) {
  const svg = $('#line-chart');
  const empty = $('#line-empty');
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date) || a.timestamp.localeCompare(b.timestamp));
  if (sorted.length < 2) {
    svg.innerHTML = '';
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  const W = 600, H = 240, P = 36;
  let running = 0;
  const pts = sorted.map((r, i) => {
    running += r.day;
    const x = P + (i / (sorted.length - 1)) * (W - 2 * P);
    const y = H - P - (running / TOTAL_GOAL) * (H - 2 * P);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `
    <line class="grid" x1="${P}" x2="${W - P}" y1="${P}" y2="${P}" stroke-dasharray="4 4"/>
    <line class="grid" x1="${P}" x2="${W - P}" y1="${H - P}" y2="${H - P}"/>
    <text class="axis-label" x="${P}" y="${P - 10}">Goal ${formatINR(TOTAL_GOAL)}</text>
    <text class="axis-label" x="${P}" y="${H - P + 18}">Oldest deposit</text>
    <text class="axis-label" x="${W - P}" y="${H - P + 18}" text-anchor="end">Latest deposit</text>
    <polyline class="line" points="${pts.join(' ')}"/>`;
}

function renderScatter(records) {
  const svg = $('#scatter-chart');
  const empty = $('#scatter-empty');
  if (!records.length) {
    svg.innerHTML = '';
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  const toDayNumber = (iso) => Date.parse(`${iso}T00:00:00Z`) / 864e5;
  const xs = records.map((r) => toDayNumber(r.date));
  const min = Math.min(...xs);
  const span = Math.max(Math.max(...xs) - min, 1);
  const W = 600, H = 240, P = 36;
  const dots = records.map((r, i) => {
    const x = P + ((xs[i] - min) / span) * (W - 2 * P);
    const y = H - P - (r.day / TOTAL_DAYS) * (H - 2 * P);
    return `<circle class="dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4"><title>Day ${r.day} · ${formatINR(r.day)} · ${r.date}</title></circle>`;
  });
  const earliest = records.reduce((m, r) => (r.date < m ? r.date : m), records[0].date);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `
    <line class="grid" x1="${P}" x2="${W - P}" y1="${H - P}" y2="${H - P}"/>
    <text class="axis-label" x="${P}" y="${H - P + 18}">${formatDate(earliest)}</text>
    <text class="axis-label" x="${W - P}" y="${H - P + 18}" text-anchor="end">Dot height = amount</text>
    ${dots.join('')}`;
}

function renderYearOptions(records) {
  const select = $('#stats-year');
  const current = String(new Date().getFullYear());
  const years = new Set([current, ...records.map((r) => r.date.slice(0, 4))]);
  const previous = select.value;
  select.innerHTML = [...years].sort().map((y) => `<option>${y}</option>`).join('');
  select.value = previous && years.has(previous) ? previous : current;
}

function renderMonthly(records) {
  const year = $('#stats-year').value;
  const months = MONTH_NAMES.map(() => ({ count: 0, total: 0, days: [] }));
  for (const r of records) {
    if (!r.date.startsWith(year)) continue;
    const m = Number(r.date.slice(5, 7)) - 1;
    months[m].count++;
    months[m].total += r.day;
    months[m].days.push(r.day);
  }
  const max = Math.max(1, ...months.map((m) => m.total));
  $('#month-bars').innerHTML = months.map((m, i) => `
    <div class="bar-col" title="${MONTH_NAMES[i]}: ${formatINR(m.total)}">
      <div class="bar" style="height:${(m.total / max) * 100}%"></div>
      <span>${MONTH_NAMES[i].slice(0, 3)}</span>
    </div>`).join('');
  $('#month-list').innerHTML = months.map((m, i) => `
    <li>
      <div><strong>${MONTH_NAMES[i]}</strong>
        <span class="muted">${m.count} deposit${m.count === 1 ? '' : 's'} · ${formatINR(m.total)}</span></div>
      <div class="muted small">${m.days.length
        ? [...m.days].sort((a, b) => a - b).map((d) => `Day ${d}`).join(', ')
        : 'No deposits'}</div>
    </li>`).join('');
}

function renderStats() {
  const records = sortedRecords();
  const s = computeStats(records);
  const set = (id, value) => { $(`#${id}`).textContent = value; };
  set('st-total', formatINR(s.totalDeposited));
  set('st-remaining', formatINR(s.remaining));
  set('st-completed', s.completed);
  set('st-pending', s.pending);
  set('st-highest', s.highest ? `Day ${s.highest} · ${formatINR(s.highest)}` : '—');
  set('st-lowest', s.lowest ? `Day ${s.lowest} · ${formatINR(s.lowest)}` : '—');
  set('st-count', s.completed);
  set('st-average', formatINR(s.average));
  set('st-percent', `${s.progress.toFixed(1)}%`);

  const pct = (s.completed / TOTAL_DAYS) * 100;
  $('#donut').style.background = `conic-gradient(var(--accent) ${pct}%, var(--track) 0)`;
  set('donut-pct', `${Math.round(pct)}%`);

  renderLineChart(records);
  renderScatter(records);
  renderYearOptions(records);
  renderMonthly(records);
}

function renderSettings() {
  const last = localStorage.getItem(LAST_BACKUP_KEY);
  $('#settings-last-backup').textContent = last ? formatTimestamp(last) : 'Never';
  $('#settings-count').textContent = `${state.records.size} deposits saved on this device`;
}

function refresh() {
  const s = computeStats(sortedRecords());
  $('#nav-pending').textContent = s.pending;
  $('#nav-completed').textContent = s.completed;
  renderDashboard();
  renderPending();
  renderCompleted();
  renderStats();
  renderSettings();
  pay.renderPayments();
}

function openDetails(day) {
  const r = state.records.get(day);
  if (!r) return;
  $('#detail-body').innerHTML = `
    <dl class="details">
      <dt>Day</dt><dd>${r.day}</dd>
      <dt>Amount</dt><dd>${formatINR(r.day)}</dd>
      <dt>Deposit date</dt><dd>${formatDate(r.date)}</dd>
      <dt>Recorded</dt><dd>${escapeHtml(formatTimestamp(r.timestamp))}</dd>
      <dt>Note</dt><dd>${r.note ? escapeHtml(r.note) : '<span class="muted">None</span>'}</dd>
    </dl>`;
  $('#detail-undo').dataset.day = day;
  showDialog($('#detail-dialog'));
}

/* ---------- events ---------- */

function bindEvents() {
  $('#theme-toggle').addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });
  window.addEventListener('hashchange', route);

  // Dashboard
  $('#dash-random').addEventListener('click', pickRandom);
  $('#backup-now').addEventListener('click', exportJson);
  $('#completion-report').addEventListener('click', exportReport);

  // Pending
  for (const id of ['pending-search', 'pending-sort', 'pending-min', 'pending-max']) {
    $(`#${id}`).addEventListener('input', renderPending);
  }
  $('#pending-random').addEventListener('click', pickRandom);
  $('#pending-grid').addEventListener('click', (e) => {
    const open = e.target.closest('[data-day]');
    const quick = e.target.closest('[data-quick]');
    if (open) openDeposit(Number(open.dataset.day));
    if (quick) quickSave(Number(quick.dataset.quick));
  });

  // Completed
  $('#completed-search').addEventListener('input', renderCompleted);
  $('#completed-sort').addEventListener('change', renderCompleted);
  $('#completed-body').addEventListener('click', (e) => {
    const view = e.target.closest('[data-view]');
    const undo = e.target.closest('[data-undo]');
    if (view) openDetails(Number(view.dataset.view));
    if (undo) undoDay(Number(undo.dataset.undo));
  });

  // Stats
  $('#stats-year').addEventListener('change', renderStats);

  // Payments (UI listeners are bound by payments.js in initPayments)
  $('#deposit-upi').addEventListener('click', () => {
    const day = pendingDay;
    $('#deposit-dialog').close();
    pay.openPaymentDialog(day);
  });

  // Deposit dialog
  $('#deposit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await completeDay({ day: pendingDay, date: $('#deposit-date').value, note: $('#deposit-note').value });
      $('#deposit-dialog').close();
      toast(`Day ${pendingDay} completed · ${formatINR(pendingDay)} saved`);
      refresh();
    } catch (err) {
      $('#deposit-error').textContent = err.message;
    }
  });
  $('#deposit-cancel').addEventListener('click', () => $('#deposit-dialog').close());
  $('#deposit-reroll').addEventListener('click', () => {
    const day = randomPendingDay(completedSet());
    if (day === null) {
      $('#deposit-dialog').close();
      toast('All days are complete.', 'info');
    } else {
      openDeposit(day, true);
    }
  });

  // Detail dialog
  $('#detail-close').addEventListener('click', () => $('#detail-dialog').close());
  $('#detail-undo').addEventListener('click', (e) => {
    const day = Number(e.currentTarget.dataset.day);
    $('#detail-dialog').close();
    undoDay(day);
  });

  // Settings
  $('#export-json').addEventListener('click', exportJson);
  $('#export-csv').addEventListener('click', exportCsv);
  $('#export-report').addEventListener('click', exportReport);
  $('#import-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) handleImport(file);
  });
  $('#reset-open').addEventListener('click', () => {
    $('#reset-input').value = '';
    $('#reset-error').textContent = '';
    showDialog($('#reset-dialog'));
  });
  $('#reset-export').addEventListener('click', exportJson);
  $('#reset-cancel').addEventListener('click', () => $('#reset-dialog').close());
  $('#reset-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if ($('#reset-input').value.trim() !== 'RESET') {
      $('#reset-error').textContent = 'Type RESET exactly to confirm.';
      return;
    }
    // Clears deposits, undo log, payment history and reconciliation records.
    // Bank accounts and display settings are kept.
    await store.replaceAll([], [], [], []);
    state.records = new Map();
    state.undoneLog = [];
    await pay.reloadPayments();
    $('#reset-dialog').close();
    refresh();
    toast('Challenge reset. Start fresh!', 'info');
  });
}

async function init() {
  initTheme();
  navigator.storage?.persist?.().catch(() => {});
  bindEvents();
  try {
    await loadFromDb();
  } catch (err) {
    console.error(err);
    toast('Could not open local storage. Progress may not be saved.', 'error');
  }
  accounts.initAccounts({ toast, confirmAction });
  await pay.initPayments({ completeDay, refresh, toast, confirmAction });
  route();
  refresh();
  registerServiceWorker();
}

/** Lets the app open and work offline and be installed. Failure is harmless: the app still runs. */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const register = () => navigator.serviceWorker.register('./service-worker.js')
    .catch((err) => console.warn('Offline support unavailable:', err));
  // init() can finish after the page's load event, so only wait if load has not happened yet.
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

init();
