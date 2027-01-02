# Unify Ops changelog

Each `## x.y.z` section becomes the notes of that version's GitHub release (see
`.github/workflows/release.yml`). Tagging a version without a section here fails before anything
is built, so add the section in the same change as the version bump.

Write for the person using the app: what they'll notice, not how it was built.

## 0.1.12

### Fixed

- Security: another website open in your browser can no longer make Unify Ops act for you (for
  example, send the queued or failed emails from your Odoo). Changes are accepted only from the
  app's own pages.
- Updated two build tools' dependencies that had published security fixes.

## 0.1.11

### Changed

- The app's About info now shows "Copyright © 2026 Rahul A B".
- The README shows the project's M8ven trust score.

## 0.1.10

### Fixed

- SOA account breakdown: lines already settled in Odoo (for example after matching a write-off)
  no longer show up: no more 0.00 month rows, and settled payments aren't listed under
  **Payments and credits** at their full original amount.

### New

- Write off what's left open on an account's payments: one posted entry in Miscellaneous
  Operations to your write-off account, matched to those payments so they're cleared. (Available
  to the app's Odoo connection; there's no button for it yet.)

## 0.1.9

### Fixed

- SOA **Creditors**: vendors you owe money to were missing, because Odoo keeps what you owe as a
  negative balance. They're listed now, with the amount to pay shown as a positive figure and
  marked **You owe**. Opening one shows its bills as bills (they were all listed as payments)
  and the monthly breakdown adds up.

## 0.1.8

### New

- **Bank & cash** tab: the current balance of every bank and cash account (with bank, cash and
  overall totals), and a ledger of every amount in and out: who it was paid to or received from,
  what it was for, and the balance after each one, starting from the period's opening balance.
  Pick an account or all of them, a month, year or custom dates, filter money in or out, search,
  and export to CSV. Payments registered in Odoo but not yet matched to a bank statement are
  included in the balance and marked **Not on statement yet**.

## 0.1.7

### Fixed

- SOA delivery audit: a statement sent just after midnight on the 1st (or on any day, for
  "Today") counted in the previous month or day, because Odoo's times are UTC. Periods now follow
  your own calendar.

## 0.1.6

### New

- **macOS installers** (Apple silicon and Intel). The app isn't signed by Apple yet, so the first
  time macOS asks: right-click Unify Ops → **Open**, or allow it in System Settings → Privacy &
  Security.
- **Send now** and **Retry failed** in Sent & scheduled emails: send a scheduled email straight
  away instead of waiting for Odoo's mail queue, or send again to the companies whose email the
  mail server refused. Companies that already got it aren't emailed twice.

### Fixed

- An email the mail server refused showed as **Sent**. It now shows **Failed** with Odoo's reason,
  and earlier sends are checked against Odoo once, so past failures show up too.
- Downloading a monthly statement failed for customers with an Arabic (or other non-Latin) name.
- The server reported version 0.1.0 instead of its real version.
- Every installer is now started on the build machines before it's published, so one that can't
  start isn't released.

## 0.1.5

### New

- **Info** menu in the desktop app: see the version you're running, check for updates, read
  what's new, browse all releases, and report an issue (with your version and system filled in).
- **Check for Updates…** (also in the Unify Ops menu on macOS) always tells you what it found:
  a new version, "you're up to date", or why it couldn't check.
- Update prompts now show what's new in the new version before you download it.
- Every release now comes with notes like these.

### Fixed

- The installed app could stop while starting with "The unify-ui service stopped while starting":
  the installer was missing part of the app screen's files.

## 0.1.4

### New

- **Download statement** on the Monthly breakdown tab: pick a company and download its statement
  split by month, as a PDF or an Excel (CSV) file, with each month's subtotal and the payments and
  credits received.
- The Summary shows VAT: sales, purchases and net each come before VAT, the VAT itself (VAT payable
  for net), and the total with VAT, in the cards, the table and the chart.

### Fixed

- In the dark theme, the selected option in toggles, tabs and filter chips is now easy to see.

## 0.1.3

### New

- Email every client and vendor from the Customers tab, now or at a scheduled time: one email per
  company, pick who receives it, add attachments, preview before sending, and follow what was sent
  or is still queued.
- Format email messages with bold, italic, underline, lists and links.
- Copy client and vendor email addresses in one click.
- Dark theme for the app and its windows, with a Light / Dark / System choice.
- The Refresh button shows when the data was last refreshed, and every tab remembers when its data
  was fetched.
- A loading window while the app starts, and clearer messages when it can't start.
- **Change Settings…** in the app menu.

### Improved

- Customers with several emails list them one per line.
- The Customers tab has a single scrollbar.

### Fixed

- Creating records on Odoo 17 and 18 failed with "tuple index out of range".

## 0.1.2

### New

- Choose how the desktop app connects: self-hosted, a remote server, or on its own with no hosted
  server.
- The app tells you when a new version is out, with a link to download it.

## 0.1.1

### New

- Send statements with the tone you pick.
- A **Logs** tab showing what the app did, and the reason when a statement couldn't be sent.
- Every tab's data is fetched together and kept, so tabs open instantly from stored data.

### Fixed

- A failed send no longer shows an error overlay over the app.

## 0.1.0

First release of Unify Ops: a desktop app (Windows and Linux) and a server for your Odoo data.

- **Summary** of sales and purchases by month or year.
- **SOA**: statements of account for customers, by email.
- **Monthly breakdown**, **Delivery audit**, **Unmapped payments**, **Product report**,
  **Price lists**, **Customers** and **Company data** tabs.
- Connects to Odoo directly with its URL, database, email and API key; data is refreshed every
  day at 08:00 and on demand.
