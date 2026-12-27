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

The tests cover the savings rules, the out-of-order acceptance scenario, undo, random selection, import validation, CSV safety, and currency formatting.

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
js/storage.js       IndexedDB persistence
js/app.js           UI rendering and event handling
tests/logic.test.js Node test suite
.github/workflows/  CI tests and GitHub Pages deployment
```

## Roadmap ideas

- Offline support with a service worker
- Optional cloud sync with sign-in (kept out of the core on purpose)
- PDF report export

## License

MIT. See [LICENSE](LICENSE).
