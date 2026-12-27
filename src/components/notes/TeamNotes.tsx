/**
 * Team notes — one panel for every staff screen that shows an airport, an
 * aircraft, an operator, a carrier, an FBO, a client or a trip.
 *
 * Add a note in one line; newest first with pinned ones on top; who wrote it
 * and when; pin; hide (kept on file, never deleted); an "old" mark after 60
 * days. `TeamNotesChip` is the small count for a card.
 *
 * Internal only: never render this in the client portal, on an operator link
 * or in an email.
 */

import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react'
import { noteKeyFor } from '@/domain/teamNoteEntries'
import {
  formatNoteAge,
  isNoteOld,
  NOTE_MAX_LENGTH,
  NOTE_OLD_AFTER_DAYS,
  noteCountLabel,
  type NoteSubjectKind,
  type TeamNote,
} from '@/domain/teamNotes'
import {
  addNote,
  hideNote,
  listNotes,
  setNotePinned,
  subscribeTeamNotes,
  teamNotesStatus,
} from '@/lib/teamNotesStore'
import '@/styles/team-notes.css'

const SHOW_FIRST = 5

/** The notes about one thing, kept up to date. */
function useNotes(kind: NoteSubjectKind, subjectKey: string): readonly TeamNote[] {
  const key = noteKeyFor(kind, subjectKey)
  const read = () => listNotes(kind, key)
  return useSyncExternalStore(subscribeTeamNotes, read, read)
}

/** A clock that ticks once a minute, so "3 min ago" stays true. */
function useMinuteClock(): string {
  const [now, setNow] = useState(() => new Date().toISOString())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date().toISOString()), 60_000)
    return () => clearInterval(t)
  }, [])
  return now
}

/** "3 notes" on a card. Shows nothing when there are none. */
export function TeamNotesChip({
  kind,
  subjectKey,
  onOpen,
}: {
  kind: NoteSubjectKind
  subjectKey: string
  /** Makes the chip a button, e.g. to open the card's details. */
  onOpen?: () => void
}) {
  const count = useNotes(kind, subjectKey).length
  if (!count) return null
  const label = noteCountLabel(count)
  return onOpen ? (
    <button type="button" className="tn-chip" onClick={onOpen} aria-label={`${label} from the team — open`} data-testid="team-notes-chip">
      {label}
    </button>
  ) : (
    <span className="tn-chip" data-testid="team-notes-chip">
      {label}
    </span>
  )
}

/** The pinned notes, one line each, for the face of a card. Nothing when none are pinned. */
export function TeamNotesPinned({ kind, subjectKey }: { kind: NoteSubjectKind; subjectKey: string }) {
  const pinned = useNotes(kind, subjectKey).filter((n) => n.pinned).slice(0, 2)
  if (!pinned.length) return null
  return (
    <div className="tn tn-pinned" role="note" aria-label="Pinned team notes" data-testid="team-notes-pinned">
      {pinned.map((n) => (
        <p key={n.id} className="tn-pinline">
          <span className="tn-tag tn-tag--pin">Pinned</span> {n.body}
          <span className="tn-pinwho"> · {n.authorName}</span>
        </p>
      ))}
    </div>
  )
}

/** For a card with no details drawer: one button that opens the notes right there. */
export function TeamNotesFold({
  kind,
  subjectKey,
  about,
  title,
}: {
  kind: NoteSubjectKind
  subjectKey: string
  about?: string
  title?: string
}) {
  const count = useNotes(kind, subjectKey).length
  const [open, setOpen] = useState(false)
  return (
    <div className="tn tn-fold" data-testid="team-notes-fold">
      <button type="button" className="tn-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Close team notes' : count ? `Team notes · ${count}` : 'Add a team note'}
      </button>
      {open && <TeamNotesPanel kind={kind} subjectKey={subjectKey} about={about} title={title} frame="plain" />}
    </div>
  )
}

function NoteRow({ note, now }: { note: TeamNote; now: string }) {
  const [sure, setSure] = useState(false)
  const old = isNoteOld(note, now)
  return (
    <li className={`tn-note${note.pinned ? ' tn-note--pinned' : ''}`} data-testid="team-note">
      <p className="tn-body">{note.body}</p>
      <div className="tn-meta">
        <span className="tn-who">{note.authorName}</span>
        <time dateTime={note.createdAt} title={`${note.createdAt.slice(0, 16).replace('T', ' ')} UTC`}>
          {formatNoteAge(note.createdAt, now)}
        </time>
        {note.pinned && <span className="tn-tag tn-tag--pin">Pinned</span>}
        {old && (
          <span className="tn-tag tn-tag--old" title={`Written more than ${NOTE_OLD_AFTER_DAYS} days ago. Check it is still true.`}>
            Old
          </span>
        )}
        <span className="tn-acts">
          {sure ? (
            <>
              <button type="button" className="tn-act tn-act--sure" onClick={() => hideNote(note.id)}>
                Yes, hide it
              </button>
              <button type="button" className="tn-act tn-act--quiet" onClick={() => setSure(false)}>
                Keep
              </button>
            </>
          ) : (
            <>
              <button type="button" className="tn-act" onClick={() => setNotePinned(note.id, !note.pinned)} aria-pressed={note.pinned}>
                {note.pinned ? 'Unpin' : 'Pin'}
              </button>
              <button type="button" className="tn-act tn-act--quiet" onClick={() => setSure(true)}>
                Hide
              </button>
            </>
          )}
        </span>
      </div>
    </li>
  )
}

export function TeamNotesPanel({
  kind,
  subjectKey,
  title = 'Team notes',
  about,
  frame = 'glass',
}: {
  kind: NoteSubjectKind
  /** Airport code, tail number, operator or carrier key, FBO, client or trip id. */
  subjectKey: string
  title?: string
  /** What the notes are about, for the box's hint: "Akron", "N123ZZ". */
  about?: string
  /** `glass` stands alone as a card; `plain` sits inside a card that is already there. */
  frame?: 'glass' | 'plain'
}) {
  const key = noteKeyFor(kind, subjectKey)
  const notes = useNotes(kind, subjectKey)
  const status = useSyncExternalStore(subscribeTeamNotes, teamNotesStatus, teamNotesStatus)
  const now = useMinuteClock()
  const [text, setText] = useState('')
  const [showAll, setShowAll] = useState(false)

  if (!key) return null

  function save(e: FormEvent) {
    e.preventDefault()
    if (addNote(kind, key, text)) setText('')
  }

  const shown = showAll ? notes : notes.slice(0, SHOW_FIRST)
  const hint = about ? `Add a note about ${about}` : 'Add a note for the team'

  return (
    <section className={`tn${frame === 'glass' ? ' tn--glass' : ''}`} aria-label={about ? `${title} about ${about}` : title} data-testid="team-notes">
      <div className="tn-head">
        <h3 className="tn-title">{title}</h3>
        {notes.length > 0 && <span className="tn-count">{noteCountLabel(notes.length)}</span>}
      </div>
      <form className="tn-add" onSubmit={save}>
        <input
          className="tn-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={hint}
          aria-label={hint}
          maxLength={NOTE_MAX_LENGTH}
          enterKeyHint="done"
          autoComplete="off"
        />
        <button type="submit" className="tn-save" disabled={!text.trim()}>
          Add
        </button>
      </form>
      {status.line && (
        <p className="tn-line" role="note" data-testid="team-notes-line">
          {status.line}
        </p>
      )}
      {notes.length === 0 ? (
        <p className="tn-line">
          {status.shared ? 'No notes yet. What you add here shows for everyone on the desk.' : 'No notes yet.'}
        </p>
      ) : (
        <>
          <ul className="tn-list">
            {shown.map((n) => (
              <NoteRow key={n.id} note={n} now={now} />
            ))}
          </ul>
          {notes.length > SHOW_FIRST && (
            <button type="button" className="tn-more" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Show fewer' : `Show all ${notes.length}`}
            </button>
          )}
        </>
      )}
    </section>
  )
}
