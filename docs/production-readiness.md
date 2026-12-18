# Public availability — 2026.51.6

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
- Confirm the actual Pages hostname and configure all three public URLs in the
  existing Google OAuth project's branding/consent settings. Check authorized
  domains, domain verification, authorized JavaScript origin and production audience
  status as applicable. Preserve the existing client ID and scope.
- Deploy only after release approval; verify public URLs without signing in and
  test actual Google consent/reconnection. No deployment, commit, tag or push is
  performed by this preparation task.

## Existing data controls and separate functional gaps

Source reviewed: `src/indexedDbStorage.ts`, `src/hooks/useDocument.ts`,
`src/auth/googleAuth.ts`, `src/googleDriveSync.ts`,
`src/sync/DriveSyncContext.tsx`, `src/components/SyncPanel.tsx`,
`src/App.tsx`, and `src/components/todo/`.

| Area | Existing implementation | Gap (not implemented in this task) |
| --- | --- | --- |
| Export | JSON import; task content/description copying | No full-document JSON download, portable backup, or account-wide export UI. Content copying is not a complete export. |
| Local deletion | Individual content deletion; successful sign-out clears the current account document and sync snapshot, legacy copy, remembered identity and token; browser site-data clearing | No in-app “erase all local data” across all account/guest/recovery keys. Sign-out requires a final successful sync and is disabled in offline/error/reauthorization states. Clearing origin data can affect other apps on that origin. |
| Cloud deletion | Content deletions synchronize into the current Drive document; Google Drive's Manage apps controls can remove hidden app data | No app-level deletion of `textbook-data.json` or all matching cloud files. The Drive service has no DELETE operation. Sign-out leaves cloud data intact. |
| Google revocation | Google Account third-party connections can remove access; `googleAuth.ts` defines a revocation helper | No exposed revocation action: sign-out calls `clearAccessToken`, not `revokeAccess`. The helper alone is not a user-facing control. Revocation does not imply cloud deletion. |

These are separate follow-up product decisions, not synchronization changes for
this release. Validate whether external deletion/revocation controls and the lack
of a user-friendly export meet the owner's legal and Google policy obligations
before publication.

## Storage/security observations

- Documents use IndexedDB `TodoAppDatabase` / `documents`; schema version unchanged.
- Remembered Google ID/name/email and active account ID use localStorage; preferences
  are also local. Tokens and expiry use sessionStorage and memory, **not memory only**.
  Expired stored token entries are not automatically purged just by expiration.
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
  changes, and guest/authenticated actions: text buttons in the desktop header,
  three labeled icon-only buttons at the bottom of the mobile tab-options menu.
- Verify modal text follows the current app language/theme, internal public links,
  Escape (including when focus is inside the document), Tab focus containment,
  outside-click dismissal and focus restoration to the header/menu trigger.
- Verify a previously installed service worker updates the pages/styles after the
  new deployment, and cached pages still open offline after worker activation.
- Reopen the installed app with a valid Google session and confirm Drive syncs
  automatically. With an expired session, confirm the reconnect dialog appears
  and that choosing **Continue offline** lets you keep editing without repeated
  prompts. Reconnect and verify that pending edits sync.
- Test export/removal instructions in the actual Google app/account context;
  Google UI labels can vary by language and account.
