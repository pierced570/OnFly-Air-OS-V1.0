import { describe, expect, it } from 'vitest'
import {
  FORM_RECEIVED_STATUS,
  OPERATOR_FORM_LIMITS,
  airportCodesFromText,
  cleanFileName,
  cleanFormText,
  companyKey,
  emptyOperatorFormDraft,
  formatDay,
  formatLiabilityCents,
  insuranceExpiryFlag,
  isBotTrapSprung,
  isDialablePhone,
  liabilityCentsFromText,
  normalizeOperatorFormFile,
  normalizeOperatorFormRow,
  operatorFormFilePath,
  operatorFormFileProblem,
  operatorFormFileType,
  operatorFormInsertRow,
  operatorFormInsuranceLine,
  operatorFormPhones,
  operatorFormsFor,
  pendingOperatorForms,
  planOperatorFiling,
  splitEmails,
  suggestOperatorsForForm,
  tailsFromText,
  tailsNotOnFile,
  telHref,
  validateOperatorForm,
  type OperatorFormAnswers,
  type OperatorFormFile,
  type OperatorFormSubmission,
} from './operatorForm'

// Made-up data only: no real company, person, phone number or tail.
const ID = '11111111-2222-4333-8444-555555555555'
const OTHER_ID = '99999999-2222-4333-8444-555555555555'

function draft(over: Partial<ReturnType<typeof emptyOperatorFormDraft>> = {}) {
  return {
    ...emptyOperatorFormDraft(),
    company: 'Zulu Charter LLC',
    contact: 'Sam Example',
    phoneDispatch: '(555) 010-0100',
    phoneOwner: '555-010-0101',
    phoneAccounting: '',
    emails: 'ops@zulu.test, AP@zulu.test',
    certificate: 'ZULA123X',
    insuranceCarrier: 'Example Mutual',
    insuranceLiability: '$5,000,000',
    insuranceExpiry: '2027-03-14',
    tails: 'N100ZU, N200ZU',
    bases: 'KCAK and KPIT',
    notes: 'Two freighters.',
    ...over,
  }
}

function answers(over: Partial<ReturnType<typeof emptyOperatorFormDraft>> = {}): OperatorFormAnswers {
  const r = validateOperatorForm(draft(over))
  if (!r.ok) throw new Error(`draft should be valid: ${JSON.stringify(r.errors)}`)
  return r.value
}

function file(kind: 'insurance' | 'd085', n = 1, over: Partial<OperatorFormFile> = {}): OperatorFormFile {
  return {
    kind,
    path: `${ID}/${kind}-${n}.pdf`,
    name: `${kind}.pdf`,
    type: 'application/pdf',
    size: 12345,
    arrived: true,
    ...over,
  }
}

function submission(over: Partial<OperatorFormSubmission> = {}): OperatorFormSubmission {
  return {
    ...answers(),
    id: ID,
    sentAt: '2026-12-20T15:04:00.000Z',
    files: [file('insurance'), file('d085')],
    status: 'pending',
    operatorId: null,
    reviewedByName: '',
    reviewedAt: null,
    ...over,
  }
}

describe('operator form: what is required', () => {
  it('accepts a full form and returns clean answers', () => {
    const r = validateOperatorForm(draft())
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value).toEqual({
      company: 'Zulu Charter LLC',
      contact: 'Sam Example',
      phoneDispatch: '(555) 010-0100',
      phoneOwner: '555-010-0101',
      phoneAccounting: '',
      emails: ['ops@zulu.test', 'ap@zulu.test'],
      certificate: 'ZULA123X',
      insuranceCarrier: 'Example Mutual',
      insuranceLiability: '$5,000,000',
      insuranceLiabilityCents: 500000000,
      insuranceExpiry: '2027-03-14',
      tails: 'N100ZU, N200ZU',
      bases: 'KCAK and KPIT',
      notes: 'Two freighters.',
    })
  })

  it('needs only a company name and one phone number', () => {
    const r = validateOperatorForm({ company: 'Zulu Charter', phoneAccounting: '555 010 0102' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.phoneAccounting).toBe('555 010 0102')
    expect(r.value.emails).toEqual([])
    expect(r.value.insuranceExpiry).toBeNull()
    expect(r.value.insuranceLiabilityCents).toBeNull()
  })

  it('says what is missing in plain words', () => {
    const r = validateOperatorForm(emptyOperatorFormDraft())
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.company).toBe('Enter your company name.')
    expect(r.errors.phones).toBe('Enter at least one phone number.')
    expect(Object.keys(r.errors).sort()).toEqual(['company', 'phones'])
  })

  it('turns down a phone number that cannot be dialled, and a bad email or date', () => {
    const r = validateOperatorForm(
      draft({ phoneDispatch: '12345', emails: 'ops@zulu.test, not-an-email', insuranceExpiry: '2027-02-30' }),
    )
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.phoneDispatch).toContain('area code')
    expect(r.errors.emails).toContain('email address')
    expect(r.errors.insuranceExpiry).toContain('date')
    // The other phone was fine, so the "at least one" message is not shown.
    expect(r.errors.phones).toBeUndefined()
  })

  it('takes at most four email addresses', () => {
    const many = ['a', 'b', 'c', 'd', 'e'].map((x) => `${x}@zulu.test`).join(' ')
    const r = validateOperatorForm(draft({ emails: many }))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.emails).toBe('Enter up to 4 email addresses.')
  })

  it('never throws on rubbish', () => {
    for (const bad of [null, undefined, 7, 'x', [], { company: 5, phoneDispatch: {} }]) {
      expect(validateOperatorForm(bad).ok).toBe(false)
    }
  })

  it('caps every box and strips markup', () => {
    const r = validateOperatorForm(
      draft({
        company: `<b>Zulu</b> ${'x'.repeat(500)}`,
        notes: `line one\n\n\n\nline two <script>alert(1)</script>${'y'.repeat(5000)}`,
        tails: 'N100ZU\u202E, N200ZU',
      }),
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.company.length).toBeLessThanOrEqual(OPERATOR_FORM_LIMITS.company)
    expect(r.value.company).not.toMatch(/[<>]/)
    expect(r.value.notes.length).toBeLessThanOrEqual(OPERATOR_FORM_LIMITS.notes)
    expect(r.value.notes).not.toMatch(/[<>]/)
    expect(r.value.notes.startsWith('line one\n\nline two')).toBe(true)
    expect(r.value.tails).toBe('N100ZU, N200ZU')
  })

  it('spots a robot by the hidden box', () => {
    expect(isBotTrapSprung(draft())).toBe(false)
    expect(isBotTrapSprung(draft({ website: 'http://spam.test' }))).toBe(true)
    expect(isBotTrapSprung(null)).toBe(false)
  })
})

describe('operator form: reading what people type', () => {
  it('cleans text', () => {
    expect(cleanFormText('  a   b  ', 10)).toBe('a b')
    expect(cleanFormText('a\tb\u0000c', 10)).toBe('a bc')
    expect(cleanFormText('abcdef', 3)).toBe('abc')
    expect(cleanFormText(42, 10)).toBe('')
    expect(cleanFormText('one\r\ntwo', 20, true)).toBe('one\ntwo')
    expect(cleanFormText('one\ntwo', 20)).toBe('one two')
  })

  it('knows a dialable phone number', () => {
    expect(isDialablePhone('(555) 010-0100')).toBe(true)
    expect(isDialablePhone('+1 555 010 0100 x12')).toBe(true)
    expect(isDialablePhone('555-0100')).toBe(false)
    expect(isDialablePhone('call me')).toBe(false)
    expect(isDialablePhone('5550100100 after 5pm')).toBe(false)
    expect(telHref('(555) 010-0100')).toBe('tel:5550100100')
    expect(telHref('+1 555 010 0100')).toBe('tel:+15550100100')
    expect(telHref('n/a')).toBe('')
  })

  it('splits a list of emails', () => {
    expect(splitEmails('Ops@Zulu.test; ap@zulu.test\nops@zulu.test')).toEqual(['ops@zulu.test', 'ap@zulu.test'])
    expect(splitEmails('')).toEqual([])
  })

  it('reads a liability amount in whole cents', () => {
    expect(liabilityCentsFromText('$5,000,000')).toBe(500000000)
    expect(liabilityCentsFromText('5000000')).toBe(500000000)
    expect(liabilityCentsFromText('5M')).toBe(500000000)
    expect(liabilityCentsFromText('5 million')).toBe(500000000)
    expect(liabilityCentsFromText('$1.5 mil')).toBe(150000000)
    expect(liabilityCentsFromText('$25MM CSL')).toBe(2500000000)
    expect(liabilityCentsFromText('500k')).toBe(50000000)
    expect(liabilityCentsFromText('$10,000,000 per occurrence')).toBe(1000000000)
    // Not one plain amount: kept as typed, never guessed.
    for (const unclear of ['', 'ask our broker', '5M / 10M', '$5M hull, $20M liability', '0', '-5M']) {
      expect(liabilityCentsFromText(unclear)).toBeNull()
    }
    expect(formatLiabilityCents(500000000)).toBe('$5,000,000')
    expect(formatLiabilityCents(150000050)).toBe('$1,500,000.50')
    expect(formatLiabilityCents(null)).toBe('')
    expect(formatLiabilityCents(0)).toBe('')
  })

  it('reads tail numbers and airport codes out of free text', () => {
    expect(tailsFromText('N100ZU, n200zu / N-300ZU and N100ZU')).toEqual(['N100ZU', 'N200ZU', 'N300ZU'])
    expect(tailsFromText('two Lears and a Falcon')).toEqual([])
    expect(tailsFromText('C-GZUL')).toEqual([])
    expect(tailsFromText('C-GZU1')).toEqual(['CGZU1'])
    expect(airportCodesFromText('KCAK, CLE and kpit')).toEqual(['KCAK', 'CLE', 'KPIT'])
    expect(airportCodesFromText('Akron and Pittsburgh')).toEqual([])
    expect(airportCodesFromText('')).toEqual([])
  })

  it('shows a day in plain form', () => {
    expect(formatDay('2027-03-14')).toBe('14 Mar 2027')
    expect(formatDay('2027-03-14T10:00:00Z')).toBe('14 Mar 2027')
    expect(formatDay('2027-13-01')).toBe('')
    expect(formatDay(null)).toBe('')
  })
})

describe('operator form: files', () => {
  it('takes PDFs and photos only', () => {
    expect(operatorFormFileType({ name: 'coi.pdf', type: 'application/pdf' })).toBe('application/pdf')
    expect(operatorFormFileType({ name: 'IMG_1.HEIC', type: '' })).toBe('image/heic')
    expect(operatorFormFileType({ name: 'photo.JPEG', type: '' })).toBe('image/jpeg')
    expect(operatorFormFileType({ name: 'photo.jpg', type: 'IMAGE/JPEG' })).toBe('image/jpeg')
    // A stated type we do not take is refused even when the name looks fine.
    expect(operatorFormFileType({ name: 'coi.pdf', type: 'text/html' })).toBeNull()
    expect(operatorFormFileType({ name: 'coi.docx', type: '' })).toBeNull()
    expect(operatorFormFileType({ name: 'page.svg', type: 'image/svg+xml' })).toBeNull()
  })

  it('says why a file cannot be sent', () => {
    expect(operatorFormFileProblem({ name: 'coi.pdf', type: 'application/pdf', size: 1000 })).toBeNull()
    expect(operatorFormFileProblem({ name: 'coi.exe', type: 'application/x-msdownload', size: 1000 })).toContain(
      'not a PDF or a photo',
    )
    expect(operatorFormFileProblem({ name: 'coi.pdf', type: 'application/pdf', size: 0 })).toContain('empty')
    expect(
      operatorFormFileProblem({ name: 'coi.pdf', type: 'application/pdf', size: OPERATOR_FORM_LIMITS.fileBytes + 1 }),
    ).toContain('15 MB')
    expect(
      operatorFormFileProblem({ name: 'coi.pdf', type: 'application/pdf', size: OPERATOR_FORM_LIMITS.fileBytes }),
    ).toBeNull()
  })

  it('names a stored file after its form, kind and number only', () => {
    expect(operatorFormFilePath(ID, 'insurance', 1, 'application/pdf')).toBe(`${ID}/insurance-1.pdf`)
    expect(operatorFormFilePath(ID, 'd085', 4, 'image/heic')).toBe(`${ID}/d085-4.heic`)
    expect(operatorFormFilePath(ID, 'd085', 5, 'image/png')).toBeNull()
    expect(operatorFormFilePath(ID, 'd085', 0, 'image/png')).toBeNull()
    expect(operatorFormFilePath('../etc', 'd085', 1, 'image/png')).toBeNull()
    expect(operatorFormFilePath(ID, 'd085', 1, 'text/html')).toBeNull()
  })

  it('keeps a file name safe to show', () => {
    expect(cleanFileName('C:\\docs\\<coi>.pdf')).toBe('C: docs coi.pdf')
    expect(cleanFileName('')).toBe('file')
    expect(cleanFileName('x'.repeat(500)).length).toBe(OPERATOR_FORM_LIMITS.fileName)
  })

  it('reads a stored file entry strictly', () => {
    expect(normalizeOperatorFormFile(file('insurance'))).toEqual(file('insurance'))
    expect(normalizeOperatorFormFile({ ...file('insurance'), arrived: false })?.arrived).toBe(false)
    // The kind must agree with the path, and the path must be one of ours.
    expect(normalizeOperatorFormFile({ ...file('insurance'), kind: 'd085' })).toBeNull()
    expect(normalizeOperatorFormFile({ ...file('insurance'), path: `${ID}/../secret.pdf` })).toBeNull()
    expect(normalizeOperatorFormFile({ ...file('insurance'), path: 'https://evil.test/x.pdf' })).toBeNull()
    expect(normalizeOperatorFormFile({ ...file('insurance'), type: 'text/html' })).toBeNull()
    expect(normalizeOperatorFormFile('nope')).toBeNull()
    // An inline copy is kept only when it is that type of file and nothing else.
    const inline = `data:application/pdf;base64,AAAA`
    expect(normalizeOperatorFormFile({ ...file('insurance'), dataUrl: inline })?.dataUrl).toBe(inline)
    expect(
      normalizeOperatorFormFile({ ...file('insurance'), dataUrl: 'data:text/html;base64,AAAA' })?.dataUrl,
    ).toBeUndefined()
    expect(
      normalizeOperatorFormFile({ ...file('insurance'), dataUrl: 'javascript:alert(1)' })?.dataUrl,
    ).toBeUndefined()
  })
})

describe('operator form: insurance expiry flag', () => {
  const today = '2026-12-28'

  it('is clear when the expiry is more than 30 days out', () => {
    expect(insuranceExpiryFlag('2027-03-14', today)).toEqual({
      state: 'ok',
      days: 76,
      label: 'Insurance good to 14 Mar 2027',
      flagged: false,
    })
    expect(insuranceExpiryFlag('2027-01-28', today).state).toBe('ok')
  })

  it('flags an expiry within 30 days', () => {
    expect(insuranceExpiryFlag('2027-01-27', today)).toEqual({
      state: 'soon',
      days: 30,
      label: 'Insurance expires in 30 days (27 Jan 2027)',
      flagged: true,
    })
    expect(insuranceExpiryFlag('2026-12-29', today).label).toBe('Insurance expires tomorrow (29 Dec 2026)')
    expect(insuranceExpiryFlag(today, today).label).toBe('Insurance expires today (28 Dec 2026)')
    expect(insuranceExpiryFlag(today, today).state).toBe('soon')
  })

  it('flags an expiry that has passed', () => {
    expect(insuranceExpiryFlag('2026-12-27', today)).toEqual({
      state: 'expired',
      days: -1,
      label: 'Insurance expired 27 Dec 2026',
      flagged: true,
    })
  })

  it('flags a missing expiry, and never throws on a bad one', () => {
    for (const none of [null, undefined, '', 'soon', '2027-02-31']) {
      expect(insuranceExpiryFlag(none, today)).toEqual({
        state: 'none',
        days: null,
        label: 'No insurance expiry on file',
        flagged: true,
      })
    }
    expect(insuranceExpiryFlag('2027-03-14', 'not a day').state).toBe('none')
  })

  it('reads a full timestamp as its UTC day', () => {
    expect(insuranceExpiryFlag('2027-03-14T23:59:59Z', '2026-12-28T05:00:00Z').days).toBe(76)
  })
})

describe('operator form: stored rows', () => {
  it('sends only what the operator filled in', () => {
    const row = operatorFormInsertRow(ID, answers(), [file('insurance', 1, { dataUrl: 'data:application/pdf;base64,AAAA' })])
    expect(Object.keys(row).sort()).toEqual(
      [
        'id',
        'company_name',
        'contact_name',
        'phone_dispatch',
        'phone_owner',
        'phone_accounting',
        'emails',
        'certificate_no',
        'insurance_carrier',
        'insurance_liability',
        'insurance_liability_cents',
        'insurance_expires_on',
        'd085_tails',
        'home_bases',
        'notes',
        'files',
      ].sort(),
    )
    // Never a status, an operator or a reviewer: the database sets those.
    for (const key of ['status', 'operator_id', 'reviewed_by', 'reviewed_by_name', 'reviewed_at', 'created_at']) {
      expect(row).not.toHaveProperty(key)
    }
    expect(row.phone_accounting).toBeNull()
    expect(row.emails).toBe('ops@zulu.test, ap@zulu.test')
    // The file itself is never put in the row.
    expect(row.files).toEqual([
      { kind: 'insurance', path: `${ID}/insurance-1.pdf`, name: 'insurance.pdf', type: 'application/pdf', size: 12345, arrived: true },
    ])
  })

  it('reads a stored row back to the same answers', () => {
    const a = answers()
    const row = { ...operatorFormInsertRow(ID, a, [file('insurance'), file('d085')]), created_at: '2026-12-20T15:04:00+00:00', status: 'pending' }
    const back = normalizeOperatorFormRow(row)
    expect(back).toEqual({
      ...a,
      id: ID,
      sentAt: '2026-12-20T15:04:00.000Z',
      files: [file('insurance'), file('d085')],
      status: 'pending',
      operatorId: null,
      reviewedByName: '',
      reviewedAt: null,
    })
  })

  it('treats a stored row as untrusted', () => {
    const good = { ...operatorFormInsertRow(ID, answers(), []), created_at: '2026-12-20T15:04:00Z' }
    expect(normalizeOperatorFormRow({ ...good, id: 'not-an-id' })).toBeNull()
    expect(normalizeOperatorFormRow({ ...good, company_name: '   ' })).toBeNull()
    expect(normalizeOperatorFormRow({ ...good, created_at: 'yesterday' })).toBeNull()
    expect(normalizeOperatorFormRow(null)).toBeNull()
    expect(normalizeOperatorFormRow([good])).toBeNull()

    const odd = normalizeOperatorFormRow({
      ...good,
      company_name: '<img src=x onerror=alert(1)>Zulu',
      status: 'approved',
      insurance_expires_on: '2027-02-31',
      insurance_liability_cents: 'lots',
      // A file from another form's folder is dropped.
      files: [file('insurance'), { ...file('d085'), path: `${OTHER_ID}/d085-1.pdf` }, 'junk'],
      operator_id: '  ',
    })
    expect(odd).not.toBeNull()
    expect(odd!.company).toBe('img src=x onerror=alert(1)Zulu')
    // An unknown status is never read as anything but "pending".
    expect(odd!.status).toBe('pending')
    expect(odd!.insuranceExpiry).toBeNull()
    expect(odd!.insuranceLiabilityCents).toBe(500000000)
    expect(odd!.files).toEqual([file('insurance')])
    expect(odd!.operatorId).toBeNull()
  })

  it('lists pending forms newest first, and filed forms by operator', () => {
    const a = submission({ id: ID, sentAt: '2026-12-20T10:00:00.000Z' })
    const b = submission({ id: OTHER_ID, sentAt: '2026-12-21T10:00:00.000Z' })
    const filed = submission({
      id: '77777777-2222-4333-8444-555555555555',
      status: 'filed',
      operatorId: 'op-1',
      sentAt: '2026-12-22T10:00:00.000Z',
    })
    const dismissed = submission({ id: '88888888-2222-4333-8444-555555555555', status: 'dismissed' })
    const all = [a, filed, dismissed, b]
    expect(pendingOperatorForms(all).map((f) => f.id)).toEqual([OTHER_ID, ID])
    expect(operatorFormsFor(all, 'op-1').map((f) => f.id)).toEqual([filed.id])
    expect(operatorFormsFor(all, 'op-2')).toEqual([])
  })

  it('lists the phone numbers with what each is for', () => {
    expect(operatorFormPhones(answers())).toEqual([
      { key: 'phoneDispatch', label: '24-hour dispatch', phone: '(555) 010-0100' },
      { key: 'phoneOwner', label: 'Owner or director of operations', phone: '555-010-0101' },
    ])
  })

  it('sums up insurance in one line', () => {
    expect(operatorFormInsuranceLine(answers())).toBe('Example Mutual · $5,000,000 · expires 14 Mar 2027')
    expect(operatorFormInsuranceLine(answers({ insuranceLiability: 'ask our broker', insuranceExpiry: '' }))).toBe(
      'Example Mutual · ask our broker',
    )
    expect(
      operatorFormInsuranceLine(answers({ insuranceCarrier: '', insuranceLiability: '', insuranceExpiry: '' })),
    ).toBe('')
    // The expiry on its own starts the line.
    expect(operatorFormInsuranceLine(answers({ insuranceCarrier: '', insuranceLiability: '' }))).toBe(
      'Expires 14 Mar 2027',
    )
  })
})

describe('operator form: putting it on an operator record', () => {
  const resolveAirport = (code: string) => (code === 'KCAK' || code === 'KPIT' ? code : code === 'CAK' ? 'KCAK' : null)

  it('makes a new record that is not approved', () => {
    const plan = planOperatorFiling(submission(), null, { resolveAirport })
    expect(plan.isNew).toBe(true)
    expect(plan.fields).toEqual({
      name: 'Zulu Charter LLC',
      onboarding_status: FORM_RECEIVED_STATUS,
      base_icao: 'KCAK',
      certificate_no: 'ZULA123X',
      ops_email: 'ops@zulu.test',
      insurance_carrier: 'Example Mutual',
      insurance_amount_cents: 500000000,
      insurance_expires_on: '2027-03-14',
      insurance_notes:
        'From their form of 20 Dec 2026: Example Mutual · $5,000,000 · expires 14 Mar 2027. As the operator typed it, not yet checked against the certificate.',
    })
    // Nothing in a filing can say "approved".
    expect(JSON.stringify(plan)).not.toMatch(/approved|active|verified/i)
    expect(plan.contacts).toEqual([
      { role: 'dispatch', name: 'Sam Example (24-hour dispatch)', cell: '(555) 010-0100', email: 'ops@zulu.test' },
      { role: 'owner', name: 'Owner or director of operations', cell: '555-010-0101', email: null },
    ])
    expect(plan.needsInfo).toEqual([
      { field: 'insurance_check', note: 'Check the insurance certificate they sent against what they typed.' },
      { field: 'd085_check', note: 'Check the D085 they sent, and its tail numbers.' },
    ])
    expect(plan.leftAlone).toEqual([])
    expect(plan.changes[0]).toBe('New operator record: Zulu Charter LLC')
  })

  it('asks for the documents that did not come', () => {
    const plan = planOperatorFiling(
      submission({ files: [file('insurance', 1, { arrived: false })] }),
      null,
      { resolveAirport },
    )
    expect(plan.needsInfo).toEqual([
      { field: 'insurance_certificate', note: 'No insurance certificate came with their form. Ask for it.' },
      { field: 'd085', note: 'No D085 came with their form. Ask for it.' },
    ])
  })

  it('fills the blanks of an existing record and leaves what staff hold alone', () => {
    const existing = {
      id: 'op-1',
      name: 'Zulu Charter',
      base_icao: 'KPIT',
      ops_email: 'dispatch@zulu.test',
      certificate_no: null,
      contact_cell: '555.010.0100',
      insurance_amount_cents: 100000000,
      insurance_carrier: 'Old Insurer',
      insurance_expires_on: '2026-06-01',
      insurance_notes: 'Renewal due each June.',
      needs_info: [{ field: 'mtow_lbs', note: 'Need MTOW' }],
    }
    const plan = planOperatorFiling(submission(), existing, { resolveAirport })
    expect(plan.isNew).toBe(false)
    // No name, base, email or step is overwritten.
    expect(plan.fields).toEqual({
      certificate_no: 'ZULA123X',
      insurance_carrier: 'Example Mutual',
      insurance_amount_cents: 500000000,
      insurance_expires_on: '2027-03-14',
      insurance_notes:
        'Renewal due each June.\nFrom their form of 20 Dec 2026: Example Mutual · $5,000,000 · expires 14 Mar 2027. As the operator typed it, not yet checked against the certificate.',
    })
    expect(plan.fields).not.toHaveProperty('onboarding_status')
    expect(plan.leftAlone).toEqual([
      'Name on file is Zulu Charter. The form says Zulu Charter LLC.',
      'Home base on file is KPIT. The form says KCAK and KPIT.',
      'Email on file is dispatch@zulu.test. The form says ops@zulu.test, ap@zulu.test.',
    ])
    // The dispatch number is already on the record, in another format.
    expect(plan.contacts).toEqual([
      { role: 'owner', name: 'Sam Example (Owner or director of operations)', cell: '555-010-0101', email: 'ops@zulu.test' },
    ])
    // Flags already on the record are kept.
    expect(plan.needsInfo.map((n) => n.field)).toEqual(['mtow_lbs', 'insurance_check', 'd085_check'])
    expect(plan.changes).toContain('Insurance expires: 14 Mar 2027 (was 1 Jun 2026)')
    expect(plan.changes).toContain('Insured up to: $5,000,000 (was $1,000,000)')
    expect(plan.changes).toContain('Insurance carrier: Example Mutual (was Old Insurer)')
  })

  it('writes nothing twice when the same form is filed again', () => {
    const first = planOperatorFiling(submission(), null, { resolveAirport })
    const after = {
      id: 'op-1',
      name: first.fields.name!,
      base_icao: first.fields.base_icao,
      ops_email: first.fields.ops_email,
      certificate_no: first.fields.certificate_no,
      insurance_amount_cents: first.fields.insurance_amount_cents,
      insurance_carrier: first.fields.insurance_carrier,
      insurance_expires_on: first.fields.insurance_expires_on,
      insurance_notes: first.fields.insurance_notes,
      needs_info: first.needsInfo,
    }
    const again = planOperatorFiling(submission(), after, {
      resolveAirport,
      knownPhones: first.contacts.map((c) => c.cell),
    })
    expect(again.fields).toEqual({})
    expect(again.contacts).toEqual([])
    expect(again.needsInfo).toEqual(first.needsInfo)
    expect(again.changes).toEqual([])
    expect(again.leftAlone).toEqual([])
  })

  it('leaves the base blank when no typed airport is known', () => {
    const plan = planOperatorFiling(submission({ bases: 'Akron, Ohio' }), null, { resolveAirport })
    expect(plan.fields).not.toHaveProperty('base_icao')
    // Without a resolver only four-letter codes are taken.
    expect(planOperatorFiling(submission({ bases: 'CAK' }), null).fields).not.toHaveProperty('base_icao')
    expect(planOperatorFiling(submission({ bases: 'KCAK' }), null).fields.base_icao).toBe('KCAK')
    expect(planOperatorFiling(submission({ bases: 'CAK' }), null, { resolveAirport }).fields.base_icao).toBe('KCAK')
  })

  it('keeps unreadable insurance wording in the notes only', () => {
    const plan = planOperatorFiling(
      submission({ ...answers({ insuranceLiability: 'ask our broker', insuranceExpiry: '' }) }),
      null,
      { resolveAirport },
    )
    expect(plan.fields).not.toHaveProperty('insurance_amount_cents')
    expect(plan.fields).not.toHaveProperty('insurance_expires_on')
    expect(plan.fields.insurance_notes).toContain('Example Mutual · ask our broker')
  })
})

describe('operator form: which record it belongs on', () => {
  const ops = [
    { id: 'a', name: 'Zulu Charter, Inc.' },
    { id: 'b', name: 'Yankee Air', contact_cell: '555 010 0101' },
    { id: 'c', name: 'X-Ray Aviation', ops_email: 'AP@zulu.test' },
    { id: 'd', name: 'Zulu Charter Cargo' },
    { id: 'e', name: 'Whiskey Jets', certificate_no: 'zula123x' },
    { id: 'f', name: 'Victor Air' },
  ]

  it('boils a company name down', () => {
    expect(companyKey('Zulu Charter, LLC')).toBe('zulu charter')
    expect(companyKey('The Zulu & Yankee Co.')).toBe('zulu and yankee')
    expect(companyKey('')).toBe('')
  })

  it('suggests the closest records, best first, and never picks for the person', () => {
    const got = suggestOperatorsForForm(answers(), ops, 5)
    expect(got.map((s) => [s.operator.id, s.why])).toEqual([
      ['e', 'Same certificate number'],
      ['a', 'Same name'],
      ['c', 'Same email'],
      ['b', 'Same phone number'],
      ['d', 'Similar name'],
    ])
    expect(suggestOperatorsForForm(answers(), ops).length).toBe(3)
    expect(suggestOperatorsForForm(answers({ company: 'Tango Flight', emails: '', certificate: '', phoneOwner: '' }), ops)).toEqual([])
  })

  it('lists typed tails that are not on the record yet', () => {
    expect(tailsNotOnFile({ tails: 'N100ZU, N200ZU, n300zu' }, ['n100zu', 'N-300ZU'])).toEqual(['N200ZU'])
    expect(tailsNotOnFile({ tails: '' }, ['N100ZU'])).toEqual([])
  })
})
