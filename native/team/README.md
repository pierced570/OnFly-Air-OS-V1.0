# OnFly Dispatch, the team's iPhone app

The screens are the same web code as the site, built into the app. This folder
is the iPhone around it. App id `com.skyiq.onflydispatch` (Apple account: SkyIQ).

- **Alerts** come from the `team-alert` server function (migration 0073).
- **Builds** run on GitHub's Apple machines: `.github/workflows/team-app.yml`.
  Every change builds for the simulator. "Run workflow" builds the real app and
  sends it to TestFlight.

## One-time set-up, by the owner of the Apple account

1. **Certificates, Identifiers & Profiles → Identifiers → +**: an App ID with
   the id above. Tick *Push Notifications* and *Time Sensitive Notifications*.
2. **App Store Connect → Apps → +**: a new iOS app with that id, named
   "OnFly Dispatch".
3. **App Store Connect → Users and Access → Integrations → App Store Connect
   API**: a team key with the *Admin* role (it makes the signing certificate).
   Download the `.p8` file; Apple shows it once.
4. **GitHub → this repo → Settings → Secrets and variables → Actions**: add
   `APPLE_TEAM_ID`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` (the text of
   that file).
5. **Certificates, Identifiers & Profiles → Keys → +**: a key with *Apple Push
   Notifications service*, for production, for the whole team. Download its
   `.p8` file; Apple offers it once.
6. **Supabase → Edge Functions → Secrets**: add `APNS_KEY` (the text of that
   file), `APNS_KEY_ID`, `APNS_TEAM_ID`.
7. **GitHub → Actions → Team iPhone app → Run workflow**. It checks the keys in
   seconds (`check-apple.mjs` says which one is wrong). About 20 minutes
   later the build is in TestFlight. Add the team as internal testers.

Never put a key in a file in this repo, a chat or an email.

A TestFlight build works for 90 days; run step 7 again before then. A change to
the screens reaches phones the same way.
