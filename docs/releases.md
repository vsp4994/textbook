# App versions and production releases

The production app displays its `package.json` version in the desktop Notes
sidebar and the mobile **Account and sync** dialog. Vite embeds it at build time.
App versions are independent of IndexedDB schema and document versions: do not
change those for a release.

## Calendar versioning

The current application version is **2026.53.7**, using **YYYY.WW.REVISION**:
calendar year, ISO week number, and an incrementing release revision within that
week. This is calendar versioning, not semantic major/minor/patch versioning.
Use unpadded numeric segments in package versions (for example `2027.3.1`).

Production deploys only when a `v*` tag is pushed. The existing workflow verifies
that the tag is numeric `vN.N.N` and exactly matches `package.json`; it does not
validate calendar dates. Pushing `main` or publishing a GitHub Release alone does
not deploy.

## One-time GitHub and Google setup

1. In **Settings → Pages → Build and deployment**, select **GitHub Actions**.
2. Keep the existing repository Actions secret `VITE_GOOGLE_CLIENT_ID`. Do not
   change the client ID or the `drive.appdata` scope for this release.
3. If **Settings → Environments → github-pages** restricts deployment branches/tags,
   allow tags matching `v*`. Optionally protect release tags with a repository ruleset.
4. In the Google OAuth project for the existing client, confirm the production
   JavaScript origin is the GitHub Pages origin (no `/textbook/` path).
5. Configure the consent screen's homepage, privacy policy and terms URLs as
   `https://<pages-host>/textbook/about.html`,
   `https://<pages-host>/textbook/privacy.html` and
   `https://<pages-host>/textbook/terms.html`. Substitute the actual Pages hostname;
   verify domain/branding requirements and production publishing status in Google.
6. Complete the owner-input checklist in [production-readiness.md](production-readiness.md)
   before submitting the public pages for OAuth review.

## Release 2026.53.7

Prepared on 31 December 2026. Changes since `v2026.53.6` (`3a95ad1`):
the staged changes on `main`. At preparation, local `main` and the recorded
`origin/main` still point to that release tag; there are no subsequent commits
or branch merges to attribute to this release.

- Replace Ledger Add/Edit Entry pages with separate `AddEntryModal` and
  `EditEntryModal` components, sharing `EntryModal` and the existing `EntryForm`.
  Opening or closing a dialog keeps its originating home/account page mounted
  and does not navigate away.
- From Ledger home, Add Entry offers account selection and the existing account
  creation flow; saving opens the selected account's details. From account
  details, the same Add modal fixes the account and hides the selector; saving
  or cancelling leaves the user on that account.
- Remove Back from entry dialogs. Keep Cancel/Save at the bottom, Close at the
  top-right, and Delete beside Close in Edit. Use the existing deletion
  confirmation with a native child-dialog wrapper so it sits above Edit,
  blocks interaction beneath it, and restores focus on cancellation.
  Successful deletion closes Edit and updates the underlying account.
- Use near-full-screen dialogs on desktop and mobile, safe-area margins,
  expanding descriptions, and internally scrolling fields. Track the visual
  viewport for keyboard/resize changes, lock background scrolling, and manage
  initial focus, focus containment, and restoration.
- Allow unsaved entry dismissal only through Close or Cancel, blocking Escape,
  backdrop dismissal, and native cancellation requests. Disable dismissal and
  duplicate submissions during saving; keep form values on validation/storage
  failure. Retain floating-search hiding while an entry dialog is open.
- Increase colored category left borders from 1px to 2px; retain the themed
  1px first-level desktop border.
- Preserve Ledger validation, opening balances, currency handling, offline-first
  persistence, isolated Drive sync, account authorization, and search. No new
  dependencies, data migrations, or document/schema-version changes.

Lint, production build, and all 84 automated tests pass. The Chromium suite now
includes desktop/mobile modal-context matrices covering explicit dismissal,
focus, nested dialogs, pending/duplicate saves, storage failures, offline sync
retry, empty states, opening balances, long descriptions, and short viewports.
Opening/closing checks verify no Notes/Ledger writes or sync requests.
Physical Android Back gestures, software keyboards, and device safe areas
still require the manual checks in [production-readiness.md](production-readiness.md).
Run staged release-version validation after staging the release documentation.

## Release 2026.53.6

Prepared on 30 December 2026. Changes since `v2026.53.5` (`1160fa9`):
the staged changes on `main`. At preparation, local `main` and the recorded
`origin/main` still point to that release tag; there are no subsequent commits
or branch merges to attribute to this release.

- Make each mobile Ledger transaction a keyboard-accessible button that opens
  Edit Entry; remove the per-entry options menu. Give entries a subtle
  theme-aware background, rounded corners, no border, and tighter spacing.
- Show **Edit Entry • Account name**, with the account name in smaller,
  secondary text, instead of a read-only Account field. Put Delete Entry at
  the right of the heading, reuse the desktop entry-action component, and
  preserve confirmation and unsaved form values when deletion is cancelled.
  Successful deletion returns to the account details.
- Share the Add/Edit Entry footer with Cancel and Save side by side. On mobile,
  reduce non-button form text, expand the description textarea into the remaining
  height, and keep the footer at the bottom. Center both forms on desktop,
  retaining their 500px maximum width.
- Add Cancel to Add Entry: discard the entry draft and return to the originating
  account or Ledger home without saving an entry.
- Hide mobile floating search in both entry forms and restore it on exit.
  Extract `FloatingSearchButton` and a shared visibility provider/hook so other
  views can request hiding without overriding another view's request.
  Desktop search and keyboard shortcuts remain unchanged.
- Use the app background for Notes list wrappers, increase first-level desktop
  category borders to 1px, and remove the category-header border.
- Keep Notes/Ledger business rules, storage, authorization, synchronization,
  dependencies, and document/schema versions unchanged.

Lint, production build, and all 82 automated tests pass. Chromium regression
checks cover mobile entry activation, form headings/actions, expanding
descriptions, add-entry cancellation from both origins, deletion cancellation,
and floating-search hiding/restoration, including leaving Ledger while editing.
See [production-readiness.md](production-readiness.md) for remaining manual
checks and staged release-version validation before tagging.

## Release 2026.53.5

Prepared on 30 December 2026. Changes since `v2026.53.4` (`37d8d68`):
the staged changes on `main`. At preparation, local `main` and the recorded
`origin/main` still point to that release tag; there are no subsequent commits
or branch merges to attribute to this release.

- Show the amount before the date in mobile Ledger transaction titles, with
  the date styled as secondary text.
- Increase mobile Ledger title text from `0.6rem` to `0.7rem`, Ledger
  description/date text from `0.5rem` to `0.6rem`, and Notes task-description
  text from `0.6rem` to `0.7rem`.
- Use the theme border color instead of orange around first-level categories
  on desktop; retain the mobile left-border accent.
- Keep account/entry operations, storage, authorization, synchronization, and
  document/schema versions unchanged.

Lint, production build, and all 82 automated tests pass. Browser checks now
verify amount-first mobile titles, secondary dates, and optional descriptions
separately. Each test reset clears the emulated viewport to prevent cascading
failures. See [production-readiness.md](production-readiness.md) for remaining
manual checks and staged release-version validation before tagging.

## Release 2026.53.4

Prepared on 29 December 2026. Changes since `v2026.53.3` (`3c531b5`):
the pending working-tree changes on `main`. At preparation, local `main` and
the recorded `origin/main` both still point to that release tag; there are no
subsequent commits or branch merges to attribute to this release.

- Show Ledger account status and optional counterparty directly beneath the
  account heading, left-aligned.
- Replace desktop Ledger entry edit/delete text buttons with labeled,
  tooltip-equipped icon buttons that remain side by side. Refresh mobile
  transaction icons, typography, account spacing, and entry-menu styling.
- Keep the task-description dialog at 90% of the viewport height in both
  preview and edit modes. Scroll content inside the dialog, keep its header
  and actions visible, and expand the editor into the available space.
- Remove desktop/mobile glass effects, the dedicated mobile glass stylesheet,
  and unused glass theme variables. Use solid theme-aware header/button surfaces.
- Refine category borders and mobile sticky-header offsets, reduce task
  description text size, and remove debug JSON/legacy Markdown-preview styles.
- Keep Notes/Ledger storage, authorization, synchronization, and document/schema
  versions unchanged.

Lint, production build, and all 82 automated tests pass. Browser regression
expectations match the updated Ledger design, with additional checks for
accessible, side-by-side desktop entry actions. See
[production-readiness.md](production-readiness.md) for required manual
validation and the staged release-version check before tagging.

## Release 2026.53.3

Prepared on 29 December 2026. Changes since `v2026.53.2`: [PR #9](https://github.com/vsp4994/textbook/pull/9)
(`ledger/first-ledger-entry`, feature commit `77730d6`, merge `fa508f2`).

- Add a Notes/Ledger switch for the approved, verified Google account. Ledger is
  also available locally in development while signed out.
- Create, edit, and delete Ledger accounts and entries. Record opening balances,
  money given or received, dates, and descriptions, with optional counterparty and
  “Tracked for” labels. See running balances, credit/debt/settled status, and totals
  grouped by currency. Account currency locks once it has transactions; deleting
  an account also deletes its entries after confirmation.
- Include authorized Ledger entries in global search and jump directly to an
  entry. Save Ledger edits offline in separate IndexedDB storage and sync
  production data to `ledger.json` in Drive’s hidden app-data folder. Ledger sync
  keeps local data if it detects a conflict and leaves the Notes document separate.
- On mobile, open **Account and sync** from the header avatar to see sync status,
  account actions, theme controls, About, Privacy, Terms, and the app version.
- Add unit and Chromium regression coverage for Ledger balances, migration,
  search, offline persistence, Drive sync and deletion, and access isolation.

## Release 2026.53.2

Release date: 28 December 2026.

- Open Starred on a fresh launch or reload, and keep the selected list when the app resumes or Google Drive sync finishes.
- Switch between lists without writing to local storage, triggering Drive sync, or opening a reconnect prompt. Content edits continue to sync normally.
- Show the version from `package.json` on all six English and French public pages. The Privacy and Terms pages also show the deployment build date in the page’s language.

## Release 2026.53.1

Release date: 28 December 2026.

- Open Starred on a fresh launch or reload, and keep the selected view when
  resuming the running app or completing a Google Drive sync.
- Keep list navigation in memory so switching views does not write to IndexedDB,
  trigger sync, or prompt for Google authorization. Existing documents remain
  readable, and content edits continue to sync.

## Release 2026.51.8

Release date: 25 December 2026.

- Reuse short-lived Google Drive authorization across same-origin browser tabs
  and PWA launches, including shared-link launches, while the token is valid.
- Validate token expiry and OAuth client ID, clear invalid authorization and
  legacy session tokens, and clear stored authorization on sign-out. Existing
  sessions may require a one-time reconnect after upgrading.
- Update security guidance and English/French privacy disclosures for the
  temporary localStorage exception. No refresh tokens are stored.
- Add unit and Chromium regression coverage for authorization persistence
  and shared-link synchronization. Installed Android PWA testing is pending.

## Release 2026.51.7

Release date: 24 December 2026.

- Let users save a shared link locally before prompting them to reconnect
  Google Drive. The reconnect dialog requires an explicit choice.
- Show the saved link title and highlight the destination in the success
  message. Link-save and task-move confirmations now stay visible for 10 seconds.

## Release 2026.51.6

- Show a localized **Google Drive sync paused** dialog when Google authorization
  expires or is rejected. A valid session still syncs automatically on startup
  and when the PWA returns to the foreground.
- Offer **Reconnect Google Drive** to resume syncing pending edits and
  **Continue offline** to keep editing without a prompt on every change.
  Routine syncs and temporary network outages do not open the dialog.
- Add Chromium regression tests for startup and resume, reconnect behavior,
  cancelled sign-in, wrong-account rejection, and safe sign-out.

## Release 2026.51.5

- Add a native Git `commit-msg` hook to validate commit message formats.
- Require release commits to stage all ten release files with matching versions,
  including the package files, English/French public pages, and release documentation.
- Add automated tests for commit validation and staged release-version checks.

## Release 2026.51.4

- Fix Import JSON visibility: show it only in development mode or for
  `vsp4994@gmail.com`, not for guests or other production accounts.
- Add a regression test for the Import JSON visibility condition.

## Release 2026.51.3

From the reviewed release commit on `main`, with a clean working tree:

```sh
npm ci
npm run lint
npm test
npm run build
```

Manually test guest and connected-account flows, English/French UI links, mobile
layout, direct legal-page URLs without authentication, and a service-worker update
from the previous deployed version. Only after approval, commit/merge as needed
and explicitly run:

```sh
git tag -a v2026.51.3 -m "Release v2026.51.3"
git push origin main
git push origin v2026.51.3
```

The tag starts verification, lint, tests, production build and Pages deployment.
Confirm both build and deploy jobs succeed. An optional GitHub Release can use
that existing tag without triggering another deployment.

## Subsequent releases

### Commit checks

Run `npm run hooks:install` once in each clone to enable the tracked
`.githooks/commit-msg` hook. It runs `commit-check.sh` before each commit.
Normal commit subjects must use `feat:`, `fix:`, `config:`, `wip:`,
`refacto:`, or `test:` followed by a message. Their release files are not checked.

Release commits must use exactly `tag: vYYYY.WW.REVISION` (for example,
`tag: v2026.53.1`). Stage changes to `package.json`, `package-lock.json`,
`docs/releases.md`, and `docs/production-readiness.md`. The hook checks these
versions and verifies that the six public HTML pages use `%APP_VERSION%`
placeholders. Vite fills those placeholders from `package.json` in development
and in the published HTML. The Privacy and Terms pages also display the UTC
date of the deployment build, formatted in English or French. Historical
release sections may remain.

Create the actual Git tag after the commit; the deployment workflow verifies
that it matches `package.json`. Local hooks can be bypassed with Git's
`--no-verify` option, so they are not a server-side enforcement mechanism.

### Release steps

1. Choose the calendar year/week and next revision for that week.
2. Update both package files without creating a commit or tag:

   ```sh
   npm version 2026.53.7 --no-git-tag-version
   ```

3. Update the current-version declaration and public-availability heading, and
   add a `## Release <version>` section with brief release notes. Retain previous
   release sections. Edit the public pages only when their content changes.
4. Run lint, tests and build, then manually test the UI and public URLs.
5. Commit both package files with the release changes and merge to `main`.
6. Tag that exact tested commit using the package version and push that specific
   tag. Never move or reuse a published tag.

For rollback, revert the affected changes and release a new calendar revision.
Installed PWAs may need to finish the service-worker update and reload before
showing the new version and policy. Production uses VitePWA's generated Workbox
worker, not `src/sw.ts`. Public HTML and compiled legal-page styles are revisioned
in its precache; explicit legal URLs are excluded from the SPA navigation fallback.
Each HTML file contains one language. The public-page helper follows the app's
`textbook.language` preference (browser language as fallback); French documents live
under `/textbook/fr/`. With JavaScript disabled, each URL retains its own language.
The application displays those same documents inside the existing modal: desktop
text actions are in the header, and mobile icon actions are in the
**Account and sync** dialog. Language/theme/embed parameters are ignored for
precache matching so localized modal documents remain available offline after
worker activation.
`npm run build` and `npm run dev` compile the shared SCSS to ignored
`public/legal.css`; after editing it during development, rerun
`npm run build:public-styles`.
