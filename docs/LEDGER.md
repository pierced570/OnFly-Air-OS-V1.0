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
| Reading an invoice file | `src/lib/ledgerInvoiceReader.ts`, `src/lib/ledgerPdfText.ts` |
| Screens | `src/pages/ledger/`, `src/styles/ledger.css` |
| Tables | `supabase/migrations/0046_trip_ledger.sql` |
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
where it can (text PDFs and email text today; photos and scans are typed once
on the card). Then it decides:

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

## Switching it on

1. Apply the staff sign-in migration (0045), then
   `supabase/migrations/0046_trip_ledger.sql`.
2. Import the old sheet. The script writes SQL to a path **outside** the
   repository; review it, then run it once:

   ```
   npx tsx scripts/ledger-seed-sql.ts /path/outside/repo/ledger_seed.sql \
     --funder "Example Funder" --funder-liability "Lines of credit" \
     --checking "Checking" --locked-through 2025-12-31
   ```

3. Deploy `quickbooks-api`. The new actions need a staff session with the
   Financials section; the existing invoice actions are unchanged.
4. Deploy `operator-invoice-inbound` without JWT verification, set the secret
   `OPERATOR_INVOICE_INBOUND_SECRET` (16 characters or more), and point the
   mail forwarder at it with the header `x-inbound-secret`.
5. Leave `QB_WRITES_ENABLED` unset.
6. On the Cash tab, open "Rules the ledger uses" and check the funder name,
   fee, and locked-through date.
