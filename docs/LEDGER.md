# Trip ledger

The ledger replaces the hand-typed financials sheet. One record per trip
drives everything. Statuses are worked out from facts, never typed. People
touch two things: the **Exceptions** queue and the **funding choice** on each
operator bill.

Open it at `/financials`. The old sheet is still at `/financials/sheet`.

All examples below are invented.

## Where the code is

| Part | Path |
| --- | --- |
| Rules and maths (pure TypeScript, tested) | `src/domain/ledger/` |
| Store, database helpers, books reader | `src/lib/ledgerStore.ts`, `src/lib/db/ledgerDb.ts`, `src/lib/ledgerBooks.ts` |
| Reading an invoice file | `src/lib/ledgerInvoiceReader.ts`, `src/lib/ledgerPdfText.ts`, `supabase/functions/llm-extract/invoice.ts` |
| Screens | `src/pages/ledger/`, `src/styles/ledger.css` |
| Tables | `supabase/migrations/0046_trip_ledger.sql`, `supabase/migrations/0052_ledger_vendor_tax.sql` |
| QuickBooks, read-only | `supabase/functions/quickbooks-api/index.ts` (actions `ledger_*`, `post_plan`) |
| Invoices by email | `supabase/functions/operator-invoice-inbound/index.ts` |
| Import of the old sheet | `scripts/ledger-seed-sql.ts` |

## Data model

Money is whole cents. Rates are basis points (100 = 1%). Dates are UTC.

| Table | One row is | Notes |
| --- | --- | --- |
| `ledger_trips` | a trip | Holds the PO as written and a cleaned PO key. The key is unique unless the trip is flagged as a PO collision. `trip_id` links to the Trip spine when the trip was booked in the app. |
| `ledger_operator_assignments` | one operator on a trip | A trip can have several. Each has a slot (1, 2, 3…), the quoted cost, and, once the invoice arrives, the final cost, invoice number, due date and file. |
| `ledger_customer_invoices` | the client invoice | Amount, dates, QuickBooks id and document number. |
| `ledger_funding` | how one operator bill is paid | `undecided`, `own_cash`, `funder` or `card`. One per assignment. The funder's name is data, set in settings. |
| `ledger_money_events` | money that moved | Client payment, operator payment, funder advance, funder repayment, funder fee, processing fee, referral, owner draw. Each says where it came from: `quickbooks` (has a transaction reference, unique) or `sheet_import` (the old sheet's tick boxes, unconfirmed). |
| `ledger_referrals` | a referral fee owed on a trip | |
| `ledger_invoice_inbox` | an operator invoice waiting, accepted or dismissed | Source is `upload`, `email` or `operator_app`. A dedupe key stops the same file or message being queued twice. |
| `ledger_sync_findings` | one disagreement with QuickBooks | Keyed so a re-run updates the same row. |
| `ledger_settings` | the rules (single row) | Funder fee, allowed invoice variance, tax set-aside, reserve window, reminder days, locked-through date, account names, funder names, owner draw accounts. |
| `ledger_audit_log` | who changed what | Written by triggers. Cannot be edited or deleted. |
| `ledger_vendor_tax` | one vendor's W-9 and 1099 record | Added by migration 0052. Keyed by the vendor's name with case, punctuation and company endings taken off. See "W-9 and 1099". |

Every table has row-level security: only signed-in staff with the Financials
section (`staff_can('financials')`) can read or write. The migration refuses
to run until the staff sign-in migration (0045) is in place.

### PO numbers and document numbers

The PO as typed is kept. A cleaned key is used for matching: the label
("PO", "#") is dropped, letters and digits are kept in runs joined by a dash,
upper case, leading zeros dropped. `PO #ab-0042` and `AB42` are both `AB-42`,
so they are the same trip. QuickBooks allows 21 characters in a document
number, so:

- client invoice document number = the PO as typed, without the label
- operator bill document number = the same for the first operator, then with
  `-B`, `-C`… for the second and later operators
- a PO too long to fit falls back to the shorter key, and is flagged if that
  does not fit either

Two trips with the same key are both flagged (`po_collision`) and wait for a
person. Nothing is excluded.

### Money on a trip

For a trip invoiced at 10,000.00 with one operator at 8,000.00, funded by the
funder at 1%, where the client paid by card and 300.00 of processing fees
were recorded:

- margin = 10,000.00 − 8,000.00 = 2,000.00
- funder fee = 1% of 8,000.00 = 80.00
- processing fees = 300.00
- net profit = 2,000.00 − 80.00 − 300.00 = 1,620.00 (less any referral fee)

The operator cost is the final invoice when there is one, otherwise the
quote (shown as "(quote)").

## How statuses derive

```
Quoted › Booked › Flown › Operator invoiced › Operator paid › Client paid › Funder repaid › Closed
```

No step is stored. Each is worked out every time from facts:

| Step | Done when |
| --- | --- |
| Quoted | the trip is on the ledger |
| Booked | the trip record says booked, or a client invoice exists, or an operator is assigned |
| Flown | the trip record says delivered, or the flight date has passed |
| Operator invoiced | every operator has a final invoice |
| Operator paid | payments linked to each operator's bill cover it |
| Client paid | payments linked to the client invoice cover it |
| Funder repaid | repayments cover what the funder advanced plus the fee. Not needed when no funder was used. |
| Closed | every step above is done or not needed |

A finished step also says what it rests on: **books** (QuickBooks shows it) or
**sheet** (only the old sheet's tick box says so, drawn hatched). When a
QuickBooks fact exists for the same thing, the sheet's version is dropped.

Each trip also lists what is missing in plain words, for example "No operator
bill", "Bill has no PDF", "Final invoice differs from bill", "Funding not
chosen".

## Operator invoices

Invoices arrive three ways and land in one inbox:

1. **Upload** on the Exceptions tab (PDF or photo).
2. **Email**: a mail forwarder posts to `operator-invoice-inbound`. Each
   attachment becomes an inbox row with the file in the private
   `operator-docs` bucket under `ledger-inbox/`.
3. **Operator app**: a trip document of kind `operator_invoice`.

The ledger reads the PO, amount, operator, invoice number, due date and tail
off the invoice. Photos, scans and PDFs are read by the assistant
(`llm-extract`, mode `extract_invoice`): a photo or a scan is sent as the
file, a PDF with text in it as its text. It returns only what is printed and
never guesses a PO. Labelled fields in the text, the file name and the email
fill anything it leaves blank, and do the whole job when the assistant is
off or fails. A file over 8 MB (7 MB for a photo) or of a kind it cannot
read, such as HEIC, is not sent. Whatever is still blank is typed once on
the card. Reading a file needs `ANTHROPIC_API_KEY` on `llm-extract`; with
only `OPENAI_API_KEY`, text is still read. Then it decides:

1. Same invoice number already on the ledger → duplicate, wait.
2. Find the trip by PO → none or more than one, wait.
3. Find the operator on that trip (by name, tail, or a `-B`/`-C` suffix on
   the PO) → no match, wait.
4. That operator already has an invoice → wait.
5. No amount on the invoice, or no quote to compare it with → wait.
6. Amount within the allowed variance of the quote (default 5%) → **accepted
   on its own**. Otherwise wait, showing both numbers.

Anything that waits is a card in the Exceptions queue with the reason and the
best guess. A person accepts it, picks the trip, or removes it with a reason.

### Invoices from the mailbox

The ledger never reads a mailbox. The mailbox hands invoices over:

1. On the Exceptions tab, **Invoices from email → Turn on**, name the
   mailbox, **Make the script**. The script carries a key that is shown once;
   the database keeps only its SHA-256 hash (`ledger_inbound_keys`).
2. Signed in to Google as that mailbox, open a new project at
   script.google.com, paste the script over what is there and save.
3. Run `setUp` once and allow it. It adds two Gmail labels, starts a
   10-minute timer and checks in with the ledger; the card turns green.

Every 10 minutes the script looks at the last 14 days for emails with a PDF
or photo attached that read like an invoice (`invoice`, `amount due`,
`balance due`, `remit`), sends each to `operator-invoice-inbound`, and labels
the thread `in-ledger`. An email the search missed is sent when a person
labels it `to-ledger`. The mailbox's own replies and QuickBooks's own
notices are skipped. The script only reads mail and adds that one label: it
never replies, forwards, deletes, archives or marks anything read.

The same file sent twice is filed once (the function keys on the file's own
fingerprint). **Turn off** on the card refuses the key from then on; delete
the Apps Script project as well to stop it running. The text of the script
is built in `src/domain/ledger/inboundMail.ts`.

## The check against QuickBooks

The Check tab reads the books for a date range and lists where the ledger and
QuickBooks disagree. It is **report only**. There is no fix button.

The app asks `quickbooks-api` for one snapshot (`ledger_snapshot`): invoices,
bills (with whether a file is attached), payments, bill payments, deposits and
purchases with their links, the funder account balance, the bank balance,
receivables, and gross profit for the range. Everything in that call is a
read.

Findings, each with the two numbers that disagree:

- client invoice with no operator bill
- bill with no PDF attached
- bill amount differs from the final operator invoice
- payment in the ledger with no matching payment in QuickBooks
- funder balance differs
- receivables differ
- margin differs from gross profit
- client invoice amount differs
- invoice on the ledger but not in QuickBooks, and the reverse
- bill in QuickBooks that matches no trip
- the same document number used twice
- ticked as paid on the old sheet but still open in QuickBooks
- payment recorded but not applied to an invoice or bill
- PO that needs a person

Findings are saved under a stable key, so running the check again updates
the same rows. A finding is cleared only when a check that covers the whole
default period (the day after the locked-through date, or 1 January, up to
today) no longer sees it; a check over a shorter range never clears anything.

Without Supabase configured the check runs against made-up sample books with
a few planted disagreements, so the screen can be tried. Sample books are
never saved.

### Posting

The ledger does **not** write to QuickBooks. A trip shows the entries that
would be made (invoice, bill per operator) as a dry run, and "Send as a dry
run" asks `post_plan` to echo them back.

Guardrails in the plan itself: nothing dated on or before the locked-through
date (and nothing at all until that date is set), nothing in the reconciled
period for a reconciled account, never a delete or a void, never a hand-made
payment (those are listed as "wait for the bank feed"), and an entry
QuickBooks already has is shown as done.

Guardrail in the function: one gate, `ledgerWriteGate`. A write would need the
secret `QB_WRITES_ENABLED` set to exactly `true` **and** `dryRun: false` in
the request. Even then nothing is posted, because no write path has been
built. Leave the secret unset.

## What QuickBooks cannot do on this plan

QuickBooks Online Essentials:

- **No classes or projects.** The document number is the only link between a
  trip and its invoice or bill. Keep it equal to the PO key.
- **21 characters** at most in a document number.
- **Bank-feed lines waiting for review are invisible to the API.** Only
  posted transactions can be read. So "paid" means a payment, bill payment,
  deposit or expense that exists in QuickBooks and is linked to the invoice or
  bill. Matching the bank feed stays a job done in QuickBooks.
- **No cleared flag on a transaction.** Whether a payment is matched to the
  bank is read from the Transaction List report. If that report cannot be
  read, the check says so and skips that finding.
- The app never creates a payment. Funder advances and repayments are bank
  feed matches made in QuickBooks, then read back.

## Cash

For each unpaid operator bill with no funding chosen, the Cash tab suggests
own cash or the funder and shows the fee saved or paid.

- reserve = tax set-aside (a share of the higher of this month's and last
  month's profit) + operator bills due within the reserve window that are
  being paid from own cash or are still undecided
- free cash = bank balance − reserve
- undecided bills are taken earliest due first: own cash while free cash
  lasts, the funder after that

This is deliberately careful: an undecided bill counts in the reserve and is
then also tested against free cash. Set "Hold cash for bills due in (days)"
to 0 to turn the bill cushion off. The bank balance is typed on the screen
until QuickBooks supplies it (set the checking account name in settings).

## W-9 and 1099

The rule: a W-9 is on file before a vendor's first payment, and what each
vendor was paid in a year is added up for the 1099.

The ledger never makes a payment, so the rule is held where a person acts:

- **Exceptions tab.** "W-9 needed before paying" lists every operator with
  no W-9 on file. Operators with a bill waiting come first (how many bills,
  how much, the earliest due date). Operators already paid with no W-9 are
  listed after them and marked "Paid without a W-9". One button, "W-9 is on
  file", asks the date it was received (today unless changed) and saves. The
  count is part of the number on the Exceptions tab.
- **Funding choice.** On the Cash tab and on a trip, the buttons for who pays
  an operator are replaced by the reason ("No W-9 on file for Example Air
  LLC…") and the same "W-9 is on file" button until that operator's W-9 is
  recorded. When one funding choice covers a whole trip, every operator on
  the trip needs a W-9. The store refuses the choice as well, so it cannot be
  made another way.
- **Cash tab, "1099 totals".** For a chosen year (this year to start with):
  each operator, what they were paid, how many payments, whether a W-9 is on
  file, and whether they get a 1099. A tick box marks an operator exempt.

How the numbers are worked out:

- A vendor is known by name. `Example Air LLC`, `example air` and
  `Example Air, Inc.` are one vendor. A shorter or longer name
  (`Example Air Charter`) is a different vendor; the screen points out the
  likeness and a person decides.
- Only money that moved counts: payments of an operator's bill. A bill, a
  quote or a funder's advance is not a payment. Money an operator sent back
  is not taken off.
- A payment counts in the year of its payment date (UTC). The old sheet kept
  no payment dates, so its "paid" ticks count in the year the trip flew, and
  the screen says how much of a total rests on that. Once QuickBooks shows
  the payment, its date is used instead.
- An operator gets a 1099 when the year's total reaches the amount for that
  year and they are not marked exempt: $600 for payments made through 2025,
  $2,000 for payments made in 2026. From 2027 the $2,000 rises with
  inflation; the ledger keeps using $2,000 and the screen says to check the
  figure with the accountant. The amounts are in one place,
  `reportableThresholdCents(year)` in `src/domain/ledger/vendorTax.ts`. The
  screen shows the amount used for the chosen year.
- Corporations and some freight payments usually do not get a 1099. The
  accountant decides who is exempt; the tick box records it.
- Exempt only changes the 1099 column. A W-9 is still wanted before paying.

`ledger_vendor_tax` holds one row per vendor: the name key, the name as
written, whether a W-9 is on file, the day it was received, exempt, who
changed it and when. Same access as the rest of the ledger (staff with
Financials only), and every change is written to the audit log.

Until migration 0052 is applied the rule is off: the ledger loads and the
funding choice works as before, and the Exceptions tab says W-9 checks are
not switched on.

## Switching it on

1. Apply the staff sign-in migration (0045), then
   `supabase/migrations/0046_trip_ledger.sql`, then
   `supabase/migrations/0052_ledger_vendor_tax.sql` (W-9 and 1099 records).
2. Import the old sheet. The script writes SQL to a path **outside** the
   repository; review it, then run it once:

   ```
   npx tsx scripts/ledger-seed-sql.ts /path/outside/repo/ledger_seed.sql \
     --funder "Example Funder" --funder-liability "Lines of credit" \
     --checking "Checking" --locked-through 2025-12-31
   ```

3. Deploy `quickbooks-api`. The new actions need a staff session with the
   Financials section; the existing invoice actions are unchanged.
4. Apply `supabase/migrations/0055_ledger_inbound_keys.sql` and deploy
   `operator-invoice-inbound` without JWT verification. Then, signed in, open
   the Exceptions tab and press **Turn on** under "Invoices from email" (see
   "Invoices from the mailbox" above). No server secret is needed for this;
   `OPERATOR_INVOICE_INBOUND_SECRET` (16 characters or more) is still honoured
   for a mail forwarder that is not a Google mailbox.
5. Leave `QB_WRITES_ENABLED` unset.
6. On the Cash tab, open "Rules the ledger uses" and check the funder name,
   fee, and locked-through date.
7. On the Exceptions tab, work through "W-9 needed before paying". Until an
   operator's W-9 is recorded, the funding choice for their bills is held.
