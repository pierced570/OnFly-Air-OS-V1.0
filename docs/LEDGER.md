# Financials (the trip ledger)

Financials is one sheet: one line per trip. Open it at `/financials`.
`/financials/sheet` (the second, older sheet) now sends people there.

What a person does on it:

- reads the sheet: date, PO, client, route, operator, aircraft and tail,
  client price, tax, operator cost, margin, and two pay states
- marks a trip **invoiced** or **paid by the client**, and an operator
  **paid**, by hand, with a date and an optional note
- pays people from the short **To pay** list at the top
- types the tax over the worked-out amount when the rule cannot know it
- edits a trip, adds one, deletes one and brings it back (see "Changing a trip
  by hand")
- ticks trips to export or delete just those
- says who fronted the money for an operator (the funding choice)
- adds an operator's invoice, or lets invoices arrive from email

**QuickBooks is off.** Nothing on these screens reads from QuickBooks or
writes to it, and nothing here moves money. See "QuickBooks" below.

All examples below are invented.

## Where the code is

| Part | Path |
| --- | --- |
| Rules and maths (pure TypeScript, tested) | `src/domain/ledger/` |
| Store and database helpers | `src/lib/ledgerStore.ts`, `src/lib/db/ledgerDb.ts` |
| Aircraft weights for the tax line | `src/lib/ledgerWeights.ts` |
| Reading an invoice file | `src/lib/ledgerInvoiceReader.ts`, `src/lib/ledgerPdfText.ts`, `supabase/functions/llm-extract/invoice.ts` |
| Screens | `src/pages/ledger/`, `src/styles/ledger.css` |
| Tables | `supabase/migrations/0046_trip_ledger.sql`, `0060_ledger_trip_marks.sql`, `0064_ledger_hand_edits.sql` |
| QuickBooks (not called from these screens) | `supabase/functions/quickbooks-api/index.ts` |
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
| `ledger_money_events` | money that moved | Client payment, operator payment, funder advance, funder repayment, funder fee, processing fee, referral, owner draw. Each says where it came from: `quickbooks` (has a transaction reference, unique) or `sheet_import` (the old sheet's tick boxes, unconfirmed). A payment marked by hand is never a row here: it is a hand mark (below). |
| `ledger_referrals` | a referral fee owed on a trip | |
| `ledger_invoice_inbox` | an operator invoice waiting, accepted or dismissed | Source is `upload`, `email` or `operator_app`. A dedupe key stops the same file or message being queued twice. |
| `ledger_sync_findings` | one disagreement with QuickBooks | No longer read or written: the check screen is gone. The table is left in place. |
| `ledger_settings` | the rules (single row) | Funder fee, allowed invoice variance, tax set-aside, reserve window, reminder days, locked-through date, account names, funder names, owner draw accounts. |
| `ledger_audit_log` | who changed what | Written by triggers. Cannot be edited or deleted. |
| `ledger_vendor_tax` | one vendor's W-9 and 1099 record | No longer read or written: a W-9 is not asked for anywhere. The table is left in place. |
| `ledger_trip_marks` | something a person marked by hand on a trip | Added by migration 0060. `client_invoiced`, `client_paid`, `operator_paid` (one per operator) or `tax_typed`, with the amount, the day, an optional note and who marked it. At most one of each per trip (per operator for `operator_paid`), so marking again changes the day and never counts money twice. |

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

The operator cost is the final invoice when there is one, otherwise the
quote (the side panel says "Still the quote"). Margin is before tax.

The side panel reads down to the **take-home**: margin, less the tax inside
the client price, the investor's fee and card fees. The sum is `takeHome` in
`src/domain/takeHome.ts`, the one definition; `tripTakeHome` only hands it
the trip's numbers. When something is missing (the aircraft's weight, who
fronted the money) it says "Take-home so far" and names what is missing. A
referral comes off after it.

### The tax line

The tax is the federal excise tax on air transportation. It applies when the
aircraft's maximum takeoff weight is over the limit in the `tax_rates` table
(`FET_EXEMPT_MTOW`, 6,000 lb). The rates and the limit are read from that
table through the pricing engine (`src/domain/tax.ts`); there is no rate
written in the ledger code. The rule is `tripTax` in
`src/domain/ledger/tripTax.ts`.

The client price is one all-in price, so the tax is **inside** it, not added
on top. For a trip invoiced at 8,500.00 on an aircraft over the limit, at the
cargo rate of 6.25%: air price = 8,500.00 ÷ 1.0625 = 8,000.00, tax = 500.00.

| The trip | The sheet shows |
| --- | --- |
| Aircraft over the limit | the amount |
| Aircraft at or under the limit | "No tax (under 6,000 lb)" |
| Weight not known | "Tax: aircraft weight not known", never a silent zero |
| Two aircraft, one over and one not | "Tax: aircraft on both sides of the weight" |
| A route that leaves the US | "Tax: international trip" |
| A person typed the amount | the typed amount, marked "typed" |

The weight comes from the aircraft on file by tail number, else from the
typical weight of its type. A type name the list only loosely matches is used
only when every candidate falls on the same side of the limit. A trip is
taken as cargo unless its trip record says passengers.

A typed amount wins over the worked-out one until it is taken off. It is
stored as a `tax_typed` hand mark.

### Invoiced and paid

Two plain states on every trip:

- **Client**: Not invoiced › Invoiced › Paid
- **Operator**: Needs paying › Paid (a trip with two operators is Paid only
  when both are; the sheet says "1 of 2 paid")

Each is worked out from what is on record: a stored payment, the old sheet's
tick box, or a hand mark. A hand mark is an app-only note. Once a payment
read from QuickBooks exists for the same thing, the hand mark and the old
sheet's tick are both dropped in its favour, so money is never counted twice.
An operator with no amount yet stays "Needs paying" until a person marks it.

**To pay**, at the top of the sheet, is every operator still needing paying:
who, which trip, how much is open, and whether their invoice has arrived.
Operators with an amount come first, oldest flight first.

## Changing a trip by hand

**Edit** in the side panel turns the trip's facts into boxes, with one Save.
**Add trip** at the top opens the same boxes empty. Margin, tax and take-home
at the foot follow what is typed.

What a person changes stays changed. Each row names the columns a person set
(`hand_fields`), and then:

- a booking that changes later updates everything else and leaves those alone
  (`mergeBookedTrip`). It starts from the rows as they stand in the database,
  not from what the page loaded earlier.
- a sheet import still knows a trip whose PO, date or route was changed, by
  how it first came in (`match_key`), so it does not add a second copy.
- the database refuses the rest: a write that is not itself a change by hand
  gets those columns put back (`ledger_keep_hand_changes()`, a trigger).
- an operator's invoice never files itself over a cost a person typed. It
  waits for a person.

When the trip page and the sheet differ because of this, the side panel says
what the trip page says.

**Deleting** is a stamp (`deleted_at`). The trip leaves the sheet, the totals
and the matching, and waits under "Deleted" at the foot with a "Bring back"
button. No booking or import brings it back. Taking an operator off a trip is
a stamp too (`removed_at`); one with a payment on record stays.

**Closed periods.** Trips dated in a filed tax year or a reconciled month are
locked. The two dates are in `src/domain/ledger/periodLock.ts`;
`books_locked_through` and `reconciled_through` in `ledger_settings` can move
them later, never earlier. A person unlocks one trip with a typed reason,
until they leave the page. A payment dated after the closed period can be
marked without unlocking: that is new business. A booking never changes a
locked trip.

**Changes**, folded in the side panel, is the audit log for that trip: who,
when, the old value and the new one, and the reason for an unlock.

## How statuses derive

```
Quoted › Booked › Flown › Operator invoiced › Operator paid › Client paid › Investor repaid › Closed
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
| Investor repaid | repayments cover what the funder advanced plus the fee. Not needed when no funder was used. |
| Closed | every step above is done or not needed |

A finished step also says what it rests on: **books** (a stored document or a
payment read from QuickBooks), **hand** (a person marked it paid, with the
day) or **sheet** (only the old sheet's tick box says so). When a QuickBooks
fact exists for the same thing, the others are dropped.

The side panel lists the eight steps under "Where it stands".

## Operator invoices

Invoices arrive three ways and land in one inbox:

1. **Upload** under "Invoices from operators" on the sheet (PDF or photo).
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

Anything that waits is a card under "Invoices from operators" with the reason
and the best guess. A person accepts it, picks the trip, or removes it with a
reason. The section is folded until opened and shows how many are waiting.

### Invoices from the mailbox

The ledger never reads a mailbox. The mailbox hands invoices over:

1. Under "Invoices from operators", **Invoices from email → Turn on**, name the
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

## QuickBooks

QuickBooks is off for now, read-only later, and posting only once things go
live.

- `QUICKBOOKS_LINK_ON` in `src/adapters/accounting.ts` is `false`, so the
  accounting adapter is the built-in stand-in.
- No file under `src/pages/ledger/` and nothing in `src/lib/ledgerStore.ts`
  calls the adapter or the `quickbooks-api` function. The page shows one
  quiet line, "QuickBooks: off".
- Marking invoiced or paid, the typed tax and the funding choice are records
  in this app only.

Kept for the day it is switched on, tested and unused by any screen:
`src/domain/ledger/books.ts` (the shape of what is read from QuickBooks),
`syncCheck.ts` (where the ledger and QuickBooks disagree) and
`postingPlan.ts` (the entries that would be made, with their guardrails:
nothing dated on or before the locked-through date, never a delete or a void,
never a hand-made payment). The server function still has its one gate,
`ledgerWriteGate`; leave the secret `QB_WRITES_ENABLED` unset.

What QuickBooks Online Essentials cannot do, for when it is read again: no
classes or projects, so the document number (the PO) is the only link between
a trip and its invoice or bill; 21 characters at most in a document number;
bank-feed lines waiting for review cannot be read, only posted transactions.

## Settings

Folded at the foot of the sheet: the investor's name, the investor's fee (it
comes off the take-home on a trip they paid for), and how far an operator's
invoice may differ from the quote and still be accepted on its own.

## Bringing a sheet in

The **Import** control at the top of the sheet takes the zip (or the csv) from
the old app's Financials export, for a signed-in person. It first shows what the
file would add: trips, operator bills and the totals. Nothing is saved until
"Add" is pressed. Then the trips go in, each bill is stored in the private
`operator-bills` bucket and put on its operator, and the rows go into the old
sheet table, which the next PO number is worked out from. A trip already here is
never changed, and choosing the same file again only finishes what is missing.

## Switching it on

1. Apply the staff sign-in migration (0045), then
   `supabase/migrations/0046_trip_ledger.sql`.
2. Apply `supabase/migrations/0060_ledger_trip_marks.sql`. Until it is
   applied the sheet still loads, but marking by hand and typing the tax are
   off and the side panel says so.
3. Apply `supabase/migrations/0064_ledger_hand_edits.sql`. Until it is applied
   the sheet still loads and says that editing, adding and deleting trips is
   not switched on yet.
4. Bring in the old app's export with **Import** on the sheet. (The script
   `scripts/ledger-seed-sql.ts` does the same as SQL written to a path
   **outside** the repository, to review and run once.)
5. Apply `supabase/migrations/0055_ledger_inbound_keys.sql` and deploy
   `operator-invoice-inbound` without JWT verification. Then, signed in, open
   "Invoices from operators" and press **Turn on** under "Invoices from
   email" (see "Invoices from the mailbox" above). No server secret is needed
   for this; `OPERATOR_INVOICE_INBOUND_SECRET` (16 characters or more) is
   still honoured for a mail forwarder that is not a Google mailbox.
6. Open "Settings" at the foot of the sheet and check the investor's name and
   fee.
7. Leave `QB_WRITES_ENABLED` unset and `QUICKBOOKS_LINK_ON` false.

## Client invoices while QuickBooks is off

- The app writes and emails its own invoice: a one-page PDF (`src/domain/invoicePdf.ts`) with one all-in price. Tax, the operator's name and the job's Notes are never on it.
- A booked trip holds a draft. Financials says "Invoiced" only once the email has gone out. If the email fails, the desk sees why and the trip stays a draft.
- "How clients pay you" is typed in Financials > Settings and printed on every invoice. Only staff with Financials can change it (migration 0068).
- When QuickBooks is switched on again, its own invoice, number and pay link take over.
- The wire instructions PDF is picked once in Financials > Settings and goes out with every invoice email. It lives in the private `invoice-files` bucket (migration 0069), never in this repo. The email and the invoice both say it is attached. If it will not open, the send stops and says so.
