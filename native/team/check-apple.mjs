// Checks the four Apple secrets before a build spends twenty minutes on them.
//
//   node native/team/check-apple.mjs              say what is wrong, in plain words
//   node native/team/check-apple.mjs --write f    also write the key file for Xcode
//
// Never prints a secret.
import crypto from 'node:crypto'
import { writeFileSync } from 'node:fs'

const APP_ID = 'com.skyiq.onflydispatch'
const API = process.env.ASC_API ?? 'https://api.appstoreconnect.apple.com'
const env = (k) => (process.env[k] ?? '').trim()
const stop = (why) => {
  console.log(`::error::${why}`)
  process.exit(1)
}

const team = env('TEAM')
const keyId = env('KEY_ID')
const issuer = env('ISSUER')
const missing = Object.entries({ APPLE_TEAM_ID: team, ASC_KEY_ID: keyId, ASC_ISSUER_ID: issuer, ASC_KEY_P8: env('KEY_P8') })
  .filter(([, v]) => !v)
  .map(([k]) => k)
if (missing.length) stop(`Not saved in GitHub yet: ${missing.join(', ')}.`)
if (!/^[A-Z0-9]{10}$/.test(team)) stop('APPLE_TEAM_ID should be ten capital letters and numbers.')
if (!/^[A-Z0-9]{8,12}$/.test(keyId)) stop('ASC_KEY_ID should be about ten capital letters and numbers.')
if (team === keyId) stop('APPLE_TEAM_ID and ASC_KEY_ID are the same. One of them was pasted twice.')
if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(issuer)) stop('ASC_ISSUER_ID should be the long one with dashes, shown above the list of keys.')

// The file's text, however it was pasted: with or without its first and last line.
const body = env('KEY_P8').replace(/-----[A-Z ]+-----/g, '').replace(/\\n|\s/g, '')
const pem = `-----BEGIN PRIVATE KEY-----\n${(body.match(/.{1,64}/g) ?? []).join('\n')}\n-----END PRIVATE KEY-----\n`
let key
try {
  key = crypto.createPrivateKey(pem)
} catch {
  stop('ASC_KEY_P8 is not a whole key. Open the .p8 file as text and copy all of it.')
}

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const now = Math.floor(Date.now() / 1000)
const head = `${b64({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${b64({ iss: issuer, iat: now - 30, exp: now + 600, aud: 'appstoreconnect-v1' })}`
const token = `${head}.${crypto.sign('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
async function ask(path) {
  const r = await fetch(API + path, { headers: { authorization: `Bearer ${token}` } })
  if (r.status === 401) stop('Apple does not accept the key. Check that ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8 all come from the same key.')
  if (r.status === 403) stop('Apple knows the key but will not let it in. It needs Admin access, and any new agreement in App Store Connect must be accepted.')
  if (!r.ok) stop(`Apple answered ${r.status}. Try again in a few minutes.`)
  return r.json()
}

const ids = await ask(`/v1/bundleIds?filter[identifier]=${APP_ID}&include=bundleIdCapabilities&limit=200`)
const id = ids.data.find((d) => d.attributes.identifier === APP_ID)
if (!id) stop(`No App ID ${APP_ID} in this Apple account.`)
if (id.attributes.seedId && id.attributes.seedId !== team) console.log('::warning::APPLE_TEAM_ID does not match the App ID prefix. If the build cannot sign, check it first.')
const can = new Set((ids.included ?? []).map((c) => c.attributes?.capabilityType))
if (!can.has('PUSH_NOTIFICATIONS')) stop('The App ID does not have Push Notifications ticked.')
if (!can.has('USERNOTIFICATIONS_TIMESENSITIVE')) console.log('::warning::Time Sensitive Notifications does not show as ticked on the App ID.')
const apps = await ask(`/v1/apps?filter[bundleId]=${APP_ID}`)
if (!apps.data.length) stop('The App ID is there, but not the app in App Store Connect.')

const at = process.argv.indexOf('--write')
if (at > 0) writeFileSync(process.argv[at + 1], pem, { mode: 0o600 })
console.log('Apple accepts the key, and the app and its alerts are set up.')
