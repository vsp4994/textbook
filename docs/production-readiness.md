# Public availability — 2026.53.7

## Owner publication blockers

- Developer and privacy-rights contact supplied by the owner: **vsp4994@gmail.com**.
  Published as a mail link on all English and French public pages.
- Complete the remaining owner-input notices on the privacy and terms pages with
  the operator/data controller's legal identity and any additional legally required
  contact details. An email address alone does not establish that legal identity.
- Confirm processing legal bases, relevant international-transfer disclosures,
  intended audience, jurisdiction and other required legal notices. Have the
  bilingual terms/policy reviewed for the intended distribution; do not assume the
  Google policy statement alone establishes organizational compliance.
- Before offering Ledger to additional accounts, review the English and French
  privacy and terms disclosures for financial entries and optional names
  recorded as counterparties or under “Tracked for.” The current privacy
  pages describe Notes storage and removal, but do not describe the separate
  Ledger storage, sync, and retention behavior below.
- Confirm the actual Pages hostname and configure all three public URLs in the
  existing Google OAuth project's branding/consent settings. Check authorized
  domains, domain verification, authorized JavaScript origin and production audience
  status as applicable. Preserve the existing client ID and scope.
- Deploy only after release approval; verify public URLs without signing in and
  test actual Google consent/reconnection.

## Existing data controls and separate functional gaps

Source reviewed: `src/indexedDbStorage.ts`, `src/hooks/useDocument.ts`,
`src/auth/googleAuth.ts`, `src/googleDriveSync.ts`,
`src/sync/DriveSyncContext.tsx`, `src/components/SyncPanel.tsx`,
`src/App.tsx`, `src/components/MobileSyncAccount.tsx`, `src/components/todo/`,
`src/search/`, and `src/features/ledger/`.

| Area | Existing implementation | Gap (not implemented in this task) |
| --- | --- | --- |
| Export | Notes JSON import; task content/description copying | No full-document download, portable backup, or account-wide export UI for Notes or Ledger. |
| Local deletion | In-app content deletion, including Ledger entries and accounts; browser site-data clearing. Successful sign-out clears the current account’s Notes document and sync snapshot, legacy copy, remembered identity and token. | No in-app “erase all local data” across account, guest, and recovery records. Sign-out requires a final successful Notes sync and leaves the separate local Ledger snapshot on the device. Clearing origin data can affect other apps on that origin. |
| Cloud deletion | Content deletions sync into the corresponding Drive document. Google Drive’s Manage apps controls can remove hidden app data. | No app-level deletion of `textbook-data.json`, `ledger.json`, or duplicate files. Sign-out leaves cloud data intact. |
| Google revocation | Google Account third-party connections can remove access; `googleAuth.ts` defines a revocation helper | No exposed revocation action: sign-out calls `clearAccessToken`, not `revokeAccess`. The helper alone is not a user-facing control. Revocation does not imply cloud deletion. |

These are separate follow-up product decisions, not synchronization changes for
this release. Validate whether external deletion/revocation controls and the lack
of a user-friendly export meet the owner's legal and Google policy obligations
before publication.

## Release validation

- Checked the pending 2026.53.7 working tree on 31 December 2026:
  `npm run lint` and `npm run build` passed, including TypeScript compilation.
- `npm test` passed all 84 tests, including Chromium desktop/mobile modal-context
  matrices and existing Ledger production, migration, deletion, search, and
  access-isolation flows. Checks cover account-selector visibility, unchanged
  underlying pages, Close/Cancel, blocked Escape/backdrop/native cancellation,
  focus trapping/restoration, nested account creation and deletion, validation,
  draft-preserving storage failures, duplicate submissions, and blocked
  dismissal while saves/deletions are pending.
- Browser checks also cover signed opening-balance controls, empty states,
  expanding/long descriptions, and scrolling fields with accessible header/footer
  in an emulated short viewport. Opening/closing entry dialogs produces no
  Notes/Ledger writes or sync requests. Drive-failure tests preserve the
  offline-first behavior: locally saved changes remain pending until retry.
- Native cancellation is exercised using cancel events and `requestClose`
  where available, not a physical Android Back gesture. Real-device keyboard,
  notch/navigation-bar, input-focus zoom, and installed-PWA checks remain pending.
- Local `main` and the recorded `origin/main` still point to `v2026.53.6`
  (`3a95ad1`); this release describes the staged changes, not additional
  commits or branch merges.
- The package files already declare 2026.53.7. The staged release-version check
  has not been run for this release; run it once the release files are staged.
  Manual checks below remain pending. No commit, release tag, or deployment
  has been created for 2026.53.7.

## Storage/security observations

- Notes uses IndexedDB `TodoAppDatabase` / `documents`; its schema version is unchanged.
- Ledger uses the separate `textbook-ledger` / `ledger-documents` IndexedDB store.
  Production sync uses `ledger.json` in the same hidden Drive `appDataFolder`
  with the existing `drive.appdata` scope. Development Ledger data is namespaced
  separately and never syncs to Drive.
- Production Ledger requires the approved Google account, an active document owner
  that matches the verified user, and the same valid token used to verify that
  identity. Losing authorization closes Ledger; signing out does not erase its
  local snapshot or force pending Ledger edits to sync.
- Remembered Google ID/name/email and active account ID use localStorage; preferences
  are also local. The short-lived Google access token is held in memory and may
  be persisted with its expiry and client ID in localStorage for reuse across PWA
  launches. Sign-out clears it. Expired tokens cannot be used; expiration alone
  does not guarantee immediate removal from storage. No refresh token is stored.
- The app has no developer document backend or application-level/end-to-end document
  encryption. Same-origin scripts can access browser storage.
- Google Identity Services loads in the application even for guests; the public
  static pages do not load it. GitHub and Google have their own technical-data
  processing, retention and terms.
- Browser persistence is not guaranteed. Offline copies of the public policy can
  remain old until the generated service worker updates and the page reloads.

## Manual release checks

- Direct GETs to `/textbook/about.html`, `/textbook/privacy.html` and
  `/textbook/terms.html` return the corresponding HTML, including in an installed
  PWA, not the application shell.
- English files and separate French files under `/textbook/fr/` are readable with
  JavaScript disabled. With JavaScript enabled, public pages follow the global
  `textbook.language` preference, falling back to browser language.
- Verify phone/desktop layout, keyboard focus/skip links, screen-reader language
  changes, and guest/authenticated actions: text buttons in the desktop header
  and labeled icon buttons in the mobile **Account and sync** dialog. On mobile,
  check the avatar, sync actions, theme switch, and version in both scopes.
- Check solid category headers and icon buttons in both themes without glass
  effects, including nested sticky headers while scrolling on mobile. Check
  the smaller task/Ledger descriptions for readability and truncation, and the
  thicker colored category left borders.
- Switch a task-description dialog between preview and edit with empty, short,
  and long content. Verify its height stays at 90% of the viewport, the editor
  fills the content area, and scrolling keeps the header/actions accessible.
  Repeat on a short screen and with the mobile keyboard open.
- In Ledger account details, verify the status/counterparty sits left-aligned
  beneath the title. On desktop, check edit/delete icons stay side by side,
  expose localized accessible names/tooltips, and work with keyboard navigation.
- On mobile, verify Ledger rows show amount first, then the secondary date,
  with an optional description below. Check the larger title/description text
  for readability, truncation, and horizontal overflow. On desktop, verify
  first-level category borders follow both themes; on mobile, retain the
  left-border accent.
- Check the borderless mobile entry backgrounds and rounded corners in both
  themes. Tap a row or activate it with Enter/Space to open Edit Entry without
  an options menu. Verify **Edit Entry • Account name**, long account names,
  and Delete/Close icons side by side at the dialog's top-right. Cancel deletion
  without losing the draft; confirm deletion and verify the same underlying
  account updates, including focus recovery when the edited row disappears.
- Open Add Entry from home and from an account on desktop and mobile. Home
  must show account selection/creation; account details must hide the selector
  and save to that account. Close/Cancel must leave the underlying page unchanged.
  Saving from home must open the selected account. Creating an account inside
  Add Entry must keep the entry draft and return focus to the entry dialog.
- In both near-full-screen entry dialogs, verify margins on every side, smaller
  non-button text, a description textarea filling the available height,
  internal field scrolling, and visible header/Cancel/Save controls.
  Repeat with validation/save errors, the account picker open, a short screen,
  device rotation, and the software keyboard open; check input-focus zoom and
  safe-area spacing on actual iOS/Android devices, including installed PWAs.
- Verify entry dialogs have no Back button and cannot be dismissed by backdrop
  clicks, Escape, or physical Android Back/system gestures. Only Close/Cancel
  may discard a draft. Neither may dismiss during saving; confirm repeated Save
  cannot create duplicate entries. Check initial focus, forward/reverse Tab
  containment, blocked background interaction/scrolling, and focus restoration
  after closing or cancelling nested deletion.
- Verify floating search is absent in both entry dialogs and restored on exit.
  Check desktop search, keyboard shortcuts, and switching to Notes after closing.
- For the public-information modal, verify text follows the current app
  language/theme, internal public links,
  Escape (including when focus is inside the document), Tab focus containment,
  outside-click dismissal and focus restoration to the header or account trigger.
- Verify a previously installed service worker updates the pages/styles after the
  new deployment, and cached pages still open offline after worker activation.
- Reopen the installed app with a valid Google session and confirm Drive syncs
  automatically. With an expired session, confirm the reconnect dialog appears
  and that choosing **Continue offline** lets you keep editing without repeated
  prompts. Reconnect and verify that pending edits sync.
- With the approved account, create and edit Ledger accounts and entries,
  verify totals across currencies, find an entry through global search, and
  confirm account deletion removes its entries. Check offline editing and
  Drive sync on retry or reopen without changing the Notes document. Verify
  Ledger closes when authorization expires and that guests and other accounts
  cannot open it or see Ledger search results in production.
- Test export/removal instructions in the actual Google app/account context;
  Google UI labels can vary by language and account.
