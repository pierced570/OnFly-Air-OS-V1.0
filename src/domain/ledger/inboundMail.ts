/**
 * Operator invoices by email: the mailbox side.
 *
 * The ledger never reads a mailbox. A small script, pasted once into the
 * mailbox's own Google account, finds invoice emails and hands each one to
 * the `operator-invoice-inbound` function with a key made on the ledger's
 * Exceptions tab. This file holds the pure parts: the search the script runs,
 * the script's text, and what the setup card should say about the mailbox.
 */

export type InboundKey = {
  id: string
  /** Which mailbox this is for, in the person's own words. */
  label: string | null
  created_by: string | null
  created_at: string
  /** Set each time the mailbox script checks in. */
  last_used_at: string | null
  revoked_at: string | null
  revoked_by: string | null
}

/** Every key starts with this, so a key is recognisable wherever it turns up. */
export const INBOUND_KEY_PREFIX = 'ofa_inv_'
/** Label the script puts on an email once the ledger has it. */
export const MAILBOX_DONE_LABEL = 'in-ledger'
/** Label a person puts on an email the search missed. */
export const MAILBOX_SEND_LABEL = 'to-ledger'
export const MAILBOX_CHECK_MINUTES = 10
export const MAILBOX_LOOK_BACK_DAYS = 14
/** Longer than this without a check-in and the card says so. */
export const MAILBOX_QUIET_MINUTES = 45

/** Senders that are never operator invoices (our own invoices going out). */
export const MAILBOX_SKIP_FROM = ['quickbooks@notification.intuit.com']

/** Where the mailbox script sends invoices. */
export function inboundEndpoint(supabaseUrl: string): string {
  return `${supabaseUrl.trim().replace(/\/+$/, '')}/functions/v1/operator-invoice-inbound`
}

/**
 * The Gmail search the script runs: recent mail with a file attached that
 * reads like an invoice, or that a person labelled by hand, and that the
 * ledger does not have yet.
 */
export function mailboxSearch(lookBackDays: number = MAILBOX_LOOK_BACK_DAYS): string {
  const days = Math.max(1, Math.round(lookBackDays))
  return [
    'has:attachment',
    `newer_than:${days}d`,
    `-label:${MAILBOX_DONE_LABEL}`,
    '-in:sent',
    '-in:drafts',
    '-in:spam',
    '-in:trash',
    `(label:${MAILBOX_SEND_LABEL} OR invoice OR "amount due" OR "balance due" OR remit)`,
  ].join(' ')
}

/** A key looks right: our prefix and enough random characters after it. */
export function looksLikeInboundKey(key: string): boolean {
  return key.startsWith(INBOUND_KEY_PREFIX) && /^[A-Za-z0-9_-]{40,}$/.test(key.slice(INBOUND_KEY_PREFIX.length))
}

export type MailboxStatus =
  | { state: 'off' }
  /** A key was made but the mailbox has not checked in yet. */
  | { state: 'waiting'; key: InboundKey }
  | { state: 'on'; key: InboundKey; last_seen_at: string; quiet_minutes: number | null }

/**
 * What the setup card shows. The newest key that is still on decides; a key
 * that has checked in wins over one that has not.
 */
export function mailboxStatus(keys: InboundKey[], nowMs: number): MailboxStatus {
  const live = keys
    .filter((k) => !k.revoked_at)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
  const seen = live
    .filter((k) => k.last_used_at)
    .sort((a, b) => (b.last_used_at ?? '').localeCompare(a.last_used_at ?? ''))[0]
  if (seen?.last_used_at) {
    const at = Date.parse(seen.last_used_at)
    const minutes = Number.isFinite(at) ? Math.floor((nowMs - at) / 60_000) : null
    return {
      state: 'on',
      key: seen,
      last_seen_at: seen.last_used_at,
      quiet_minutes: minutes != null && minutes > MAILBOX_QUIET_MINUTES ? minutes : null,
    }
  }
  return live[0] ? { state: 'waiting', key: live[0] } : { state: 'off' }
}

/** "3 minutes ago", "2 hours ago", "4 days ago". */
export function checkInAgo(iso: string, nowMs: number): string {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return 'at an unknown time'
  const minutes = Math.max(0, Math.floor((nowMs - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.floor(hours / 24)
  return `${days} days ago`
}

function quoted(text: string): string {
  return JSON.stringify(text)
}

/**
 * The script a person pastes into script.google.com while signed in as the
 * mailbox. It only reads mail and adds one label: it never replies, forwards,
 * deletes, archives or marks anything read.
 */
export function mailboxScript(input: { endpoint: string; key: string }): string {
  const lines = [
    '/**',
    ' * OnFly Air: operator invoices from this mailbox to the trip ledger.',
    ' *',
    ' * Run setUp once. After that, every ' + MAILBOX_CHECK_MINUTES + ' minutes, this finds emails from the',
    ' * last ' + MAILBOX_LOOK_BACK_DAYS + ' days that have a PDF or photo attached and read like an invoice',
    ' * (or that you labelled "' + MAILBOX_SEND_LABEL + '"), hands each one to the ledger, and labels',
    ' * it "' + MAILBOX_DONE_LABEL + '".',
    ' *',
    ' * It never replies, forwards, deletes, archives or marks anything read.',
    ' * To stop it: turn it off on the ledger, then delete this project.',
    ' */',
    'var LEDGER_URL = ' + quoted(input.endpoint) + ';',
    'var LEDGER_KEY = ' + quoted(input.key) + ';',
    'var CHECK_EVERY_MINUTES = ' + MAILBOX_CHECK_MINUTES + ';',
    'var LOOK_BACK_DAYS = ' + MAILBOX_LOOK_BACK_DAYS + ';',
    'var DONE_LABEL = ' + quoted(MAILBOX_DONE_LABEL) + ';',
    'var SEND_LABEL = ' + quoted(MAILBOX_SEND_LABEL) + ';',
    'var SEARCH = ' + quoted(mailboxSearch()) + ';',
    '// Senders that are never operator invoices. Add more between the brackets.',
    'var SKIP_FROM = ' + JSON.stringify(MAILBOX_SKIP_FROM) + ';',
    'var MAX_THREADS_PER_RUN = 25;',
    'var MAX_FILES_PER_EMAIL = 10;',
    'var MAX_FILE_BYTES = 15 * 1024 * 1024;',
    'var MAX_BYTES_PER_REQUEST = 8 * 1024 * 1024;',
    'var FILE_TYPES = /\\.(pdf|png|jpe?g|heic|heif|webp|tiff?)$/i;',
    '',
    '/** Run this once. It adds the two labels, starts the timer and tests the key. */',
    'function setUp() {',
    '  label_(DONE_LABEL);',
    '  label_(SEND_LABEL);',
    '  ScriptApp.getProjectTriggers().forEach(function (t) {',
    "    if (t.getHandlerFunction() === 'sendInvoicesToLedger') ScriptApp.deleteTrigger(t);",
    '  });',
    "  ScriptApp.newTrigger('sendInvoicesToLedger').timeBased().everyMinutes(CHECK_EVERY_MINUTES).create();",
    '  var res = post_({ ping: true });',
    "  if (!res.ok) throw new Error('The ledger did not accept the key (' + res.code + '). ' + res.text);",
    "  Logger.log('Connected. Invoices will reach the ledger every ' + CHECK_EVERY_MINUTES + ' minutes.');",
    '  sendInvoicesToLedger();',
    '}',
    '',
    '/** Runs on the timer. Safe to run by hand too. */',
    'function sendInvoicesToLedger() {',
    '  var ping = post_({ ping: true });',
    "  if (!ping.ok) throw new Error('The ledger refused the key (' + ping.code + '). Make a new script on the ledger.');",
    '  var done = label_(DONE_LABEL);',
    '  var mine = myAddresses_();',
    '  var cutoff = Date.now() - LOOK_BACK_DAYS * 24 * 60 * 60 * 1000;',
    '  var sent = 0;',
    '  GmailApp.search(SEARCH, 0, MAX_THREADS_PER_RUN).forEach(function (thread) {',
    '    var allOk = true;',
    '    thread.getMessages().forEach(function (message) {',
    '      if (message.isDraft() || message.getDate().getTime() < cutoff) return;',
    '      var from = message.getFrom() || "";',
    '      if (matches_(from, mine) || matches_(from, SKIP_FROM)) return;',
    '      var files = message',
    '        .getAttachments({ includeInlineImages: false, includeAttachments: true })',
    '        .filter(function (a) {',
    '          return FILE_TYPES.test(a.getName() || "") && a.getSize() > 0 && a.getSize() <= MAX_FILE_BYTES;',
    '        })',
    '        .slice(0, MAX_FILES_PER_EMAIL);',
    '      if (!files.length) return;',
    '      batches_(files).forEach(function (batch) {',
    '        var res = post_({',
    '          from: from,',
    '          subject: message.getSubject(),',
    '          text: (message.getPlainBody() || "").slice(0, 20000),',
    '          message_id: message.getId(),',
    '          attachments: batch.map(function (a) {',
    '            return {',
    '              filename: a.getName(),',
    '              content_type: a.getContentType(),',
    '              content: Utilities.base64Encode(a.getBytes()),',
    '            };',
    '          }),',
    '        });',
    '        if (res.ok) sent += batch.length;',
    '        else {',
    '          allOk = false;',
    "          Logger.log('Not sent (' + res.code + '): ' + message.getSubject() + ' ' + res.text);",
    '        }',
    '      });',
    '    });',
    '    if (allOk) thread.addLabel(done);',
    '  });',
    "  Logger.log('Files handed to the ledger this run: ' + sent);",
    '}',
    '',
    'function post_(body) {',
    '  var res = UrlFetchApp.fetch(LEDGER_URL, {',
    "    method: 'post',",
    "    contentType: 'application/json',",
    "    headers: { 'x-inbound-secret': LEDGER_KEY },",
    '    payload: JSON.stringify(body),',
    '    muteHttpExceptions: true,',
    '  });',
    '  var code = res.getResponseCode();',
    '  return { ok: code >= 200 && code < 300, code: code, text: res.getContentText().slice(0, 300) };',
    '}',
    '',
    '/** Groups files so no single request is too large. */',
    'function batches_(files) {',
    '  var out = [];',
    '  var current = [];',
    '  var size = 0;',
    '  files.forEach(function (a) {',
    '    if (current.length && size + a.getSize() > MAX_BYTES_PER_REQUEST) {',
    '      out.push(current);',
    '      current = [];',
    '      size = 0;',
    '    }',
    '    current.push(a);',
    '    size += a.getSize();',
    '  });',
    '  if (current.length) out.push(current);',
    '  return out;',
    '}',
    '',
    'function label_(name) {',
    '  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);',
    '}',
    '',
    "/** This mailbox's own addresses, so its own replies are never sent. */",
    'function myAddresses_() {',
    '  var out = [];',
    '  try {',
    '    out.push(Session.getEffectiveUser().getEmail());',
    '  } catch (e) {}',
    '  try {',
    '    out = out.concat(GmailApp.getAliases());',
    '  } catch (e) {}',
    '  return out.filter(function (a) {',
    '    return a;',
    '  });',
    '}',
    '',
    'function matches_(from, addresses) {',
    '  var f = String(from).toLowerCase();',
    '  return addresses.some(function (a) {',
    '    return f.indexOf(String(a).toLowerCase()) !== -1;',
    '  });',
    '}',
    '',
  ]
  return lines.join('\n')
}
