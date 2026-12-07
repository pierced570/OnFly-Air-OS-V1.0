/**
 * Network → Operators → Find new — FlightList PRO link + staff login card.
 */

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import {
  FLIGHTLISTPRO_HOME_URL,
  FLIGHTLISTPRO_LOGIN_URL,
  FLIGHTLISTPRO_VAULT_LABEL,
  isFlightListProVaultLabel,
} from '@/domain/operatorsHub'
import {
  listVaultEntries,
  restoreVaultFromLocalSeed,
  subscribeVault,
  upsertVaultEntry,
} from '@/lib/vaultStore'

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    return false
  }
}

export function FindNewOperatorsPanel() {
  const vault = useSyncExternalStore(
    subscribeVault,
    listVaultEntries,
    listVaultEntries,
  )
  const entry = useMemo(
    () => vault.find((e) => isFlightListProVaultLabel(e.label)) ?? null,
    [vault],
  )

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    restoreVaultFromLocalSeed()
  }, [])

  useEffect(() => {
    if (!entry) {
      setUsername('')
      setPassword('')
      setEditing(true)
      return
    }
    setUsername(entry.username)
    setPassword(entry.password)
    setEditing(false)
  }, [entry])

  const loginUrl = (entry?.url || '').trim() || FLIGHTLISTPRO_LOGIN_URL

  function saveLogin() {
    upsertVaultEntry({
      id: entry?.id,
      label: FLIGHTLISTPRO_VAULT_LABEL,
      credential_type: 'login',
      username: username.trim(),
      password,
      url: FLIGHTLISTPRO_LOGIN_URL,
      notes:
        entry?.notes ||
        'Part 135 / charter sourcing directory — find operators outside our priority lists.',
    })
    setNote('Saved to Vault')
    setEditing(false)
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <header>
        <h2 className="text-lg font-semibold text-cream sm:text-xl">
          Find new operators
        </h2>
        <p className="mt-1 text-sm text-muted">
          Use FlightList PRO to source operators we do not already work with.
          Open the directory, then keep our login here for the desk.
        </p>
      </header>

      <a
        href={loginUrl}
        target="_blank"
        rel="noreferrer"
        className="flex items-center justify-between gap-3 rounded-lg border border-gold/40 bg-gold/10 px-4 py-4 text-cream transition-colors hover:border-gold hover:bg-gold/15"
      >
        <div className="min-w-0">
          <p className="text-sm font-semibold text-gold">Open FlightList PRO</p>
          <p className="mt-0.5 truncate font-mono text-xs text-muted">
            {loginUrl}
          </p>
        </div>
        <span className="shrink-0 text-gold" aria-hidden>
          →
        </span>
      </a>

      <section className="rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-muted">
              Our login
            </p>
            <p className="mt-1 text-sm text-cream">{FLIGHTLISTPRO_VAULT_LABEL}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <a
              href={FLIGHTLISTPRO_HOME_URL}
              target="_blank"
              rel="noreferrer"
              className="text-xs text-gold hover:text-gold-lt"
            >
              Site home
            </a>
            <Link
              to="/admin/keys"
              className="text-xs text-muted hover:text-cream"
            >
              Vault →
            </Link>
          </div>
        </div>

        {editing ? (
          <div className="mt-4 space-y-3">
            <label className="block text-xs text-muted">
              Username
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                className="mt-1 w-full rounded-md border border-border bg-ink px-3 py-2 font-mono text-sm text-cream outline-none focus:border-gold"
                placeholder="FlightList username / email"
              />
            </label>
            <label className="block text-xs text-muted">
              Password
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                className="mt-1 w-full rounded-md border border-border bg-ink px-3 py-2 font-mono text-sm text-cream outline-none focus:border-gold"
                placeholder="Password"
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={showPassword}
                onChange={(e) => setShowPassword(e.target.checked)}
              />
              Show password
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={saveLogin}
                disabled={!username.trim() || !password}
                className="rounded-md bg-gold px-3 py-2 text-xs font-semibold text-ink disabled:opacity-40"
              >
                Save login
              </button>
              {entry ? (
                <button
                  type="button"
                  onClick={() => {
                    setUsername(entry.username)
                    setPassword(entry.password)
                    setEditing(false)
                  }}
                  className="rounded-md border border-border px-3 py-2 text-xs text-muted hover:text-cream"
                >
                  Cancel
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <CredentialRow
              label="Username"
              value={entry?.username ?? ''}
              onCopied={() => setNote('Username copied')}
            />
            <CredentialRow
              label="Password"
              value={entry?.password ?? ''}
              secret
              revealed={showPassword}
              onToggleReveal={() => setShowPassword((v) => !v)}
              onCopied={() => setNote('Password copied')}
            />
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="text-xs text-gold hover:text-gold-lt"
            >
              Edit login
            </button>
          </div>
        )}

        {note ? <p className="mt-3 text-xs text-gold">{note}</p> : null}
        {!entry && !editing ? (
          <p className="mt-3 text-xs text-muted">
            No FlightList PRO credential in Vault yet — enter it above.
          </p>
        ) : null}
      </section>
    </div>
  )
}

function CredentialRow(props: {
  label: string
  value: string
  secret?: boolean
  revealed?: boolean
  onToggleReveal?: () => void
  onCopied: () => void
}) {
  const display =
    props.secret && !props.revealed
      ? props.value
        ? '••••••••••••'
        : '—'
      : props.value || '—'

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-ink/60 px-3 py-2.5">
      <div className="min-w-0">
        <p className="text-[11px] uppercase tracking-wider text-muted">
          {props.label}
        </p>
        <p className="mt-0.5 truncate font-mono text-sm text-cream">{display}</p>
      </div>
      <div className="flex shrink-0 gap-2">
        {props.secret && props.value ? (
          <button
            type="button"
            onClick={props.onToggleReveal}
            className="rounded-md border border-border px-2 py-1 text-[11px] text-muted hover:text-cream"
          >
            {props.revealed ? 'Hide' : 'Show'}
          </button>
        ) : null}
        <button
          type="button"
          disabled={!props.value}
          onClick={() => {
            void copyText(props.value).then((ok) => {
              if (ok) props.onCopied()
            })
          }}
          className="rounded-md border border-border px-2 py-1 text-[11px] text-gold disabled:opacity-40"
        >
          Copy
        </button>
      </div>
    </div>
  )
}
