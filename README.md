# 365 Days, My Savings Challenge

A personal savings tracker for a 365-day challenge. Savings day N is worth ₹N, so the full challenge totals **₹66,795**. You choose when to save, how much, and which day to complete. The app only records and reports your progress.

## Features

- **Freedom first:** no compulsory deposits, reminders, or deadlines. Complete days in any order, on any date, as many as you like.
- **Automatic maths:** totals, remaining amount, progress, and averages are derived from completed days. Nothing is entered manually.
- **Disappearing completed days:** completed days leave Pending Days immediately.
- **Pending Days:** search, sort, amount-range filter, quick "Save today" button, and random day picker.
- **Completed Deposits:** search, sort, details view, and undo with confirmation. Undone records move to an auditable undo log.
- **Statistics:** key metrics, donut, progress curve, deposit history chart, and a monthly report.
- **Backups:** JSON backup and import (validated before anything changes), CSV export, and printable HTML report.
- **Local-first:** data is stored in IndexedDB in your browser. Nothing is sent to a server.
- **Polished UI:** light and dark themes, responsive layout (sidebar on desktop, bottom navigation on mobile), keyboard and screen-reader support, and reduced-motion support.

## Manual UPI payments (local mode)

Pick a pending day, then choose **Pay by UPI**. The app shows the amount, your receiving UPI ID, and a unique reference such as `365D200K7Q2MX`. On a phone it opens your UPI app with those details filled in. On a desktop it shows a QR code for the same payment.

**Important limit:** UPI payments are not reported to this app. A UPI payment reaches your bank, and no third party is told about it, so the app cannot confirm it on its own. A day is completed only when you reconcile it:

1. Download your bank statement as CSV.
2. Open **Payment History**, choose the file, and check the column mapping.
3. Review each suggestion and click **Confirm match**. Only confirmed matches count.

Confirmed days are labelled "Verified (bank statement)". Automatic verification needs a payment gateway merchant account with signed webhooks. That is a separate phase and needs a backend.

Duplicate protection: a bank line can be used for only one deposit, and re-importing the same statement will not count it again. Pending and failed payments never count toward savings.

## Run locally

No build step is needed. ES modules require a local server, so opening `index.html` directly will not work.

```bash
npm start
# then open http://localhost:8000
```

Any static server works too, for example `npx serve .`.

## Run the tests

Requires Node.js 18 or later.

```bash
npm test
```

The tests cover the savings rules, the out-of-order acceptance scenario, undo, random selection, import validation, CSV safety, currency formatting, and the manual UPI rules (references, UPI links, statement parsing, match suggestions, and backup validation).

## Deploy to GitHub Pages

1. Push this repository to GitHub (see below).
2. Go to **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Each push to `main` runs the tests and then deploys the site. The live URL appears in the workflow summary.

## Push to GitHub

```bash
git init
git add .
git commit -m "Initial commit: 365 Days savings challenge"
git branch -M main
git remote add origin https://github.com/<your-username>/365-days-savings-challenge.git
git push -u origin main
```

## Your data

Deposits live only in the browser you use. Clearing site data, using a private window, or switching devices will lose them, so export a backup regularly (Settings → Export backup). Import restores a backup on any device. Real backups and CSVs are excluded from Git by `.gitignore`.

## Project structure

```
index.html          App shell and dialogs
css/styles.css      Theme variables, layout, components, responsive rules
js/logic.js         Pure rules: totals, validation, CSV, report (unit tested)
js/upi.js           Pure UPI rules: references, links, statement parsing, matching (unit tested)
js/storage.js       IndexedDB persistence (version 2: adds payments and bank lines)
js/payments.js      Payment dialog, payment history, reconciliation, UPI settings UI
js/app.js           UI rendering and event handling
js/vendor/qrcode.js Vendored QR generator (MIT), so payment data never leaves the browser
tests/logic.test.js Savings rules test suite
tests/upi.test.js   Manual UPI test suite
.github/workflows/  CI tests and GitHub Pages deployment
```

## Roadmap ideas

- Offline support with a service worker
- Optional cloud sync with sign-in (kept out of the core on purpose)
- PDF report export

## License

MIT. See [LICENSE](LICENSE).
