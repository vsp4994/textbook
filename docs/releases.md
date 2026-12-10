# App versions and production releases

The app displays its `package.json` version beside the sync status on every screen size.
Vite embeds this version at build time. It is independent of the IndexedDB schema
and document versions; do not change those for an app release.

The first version is **1.0.0**. Production deploys only when a `v*` tag is pushed.
The workflow rejects tags that do not exactly match the package version or use
the stable `vMAJOR.MINOR.PATCH` format. Pushing `main` alone no longer deploys.

## One-time GitHub setup

1. Commit and merge these changes after manual UI testing.
2. In **Settings → Pages → Build and deployment**, select **GitHub Actions**.
3. Keep the existing repository Actions secret `VITE_GOOGLE_CLIENT_ID`.
4. In **Settings → Environments → github-pages**, allow deployment tags matching
   `v*` if deployment branch/tag restrictions are enabled.
5. Optionally add a repository tag ruleset for `v*` to restrict who can create,
   update, or delete release tags.

## First release

Run these commands from the tested release commit on `main`, with a clean working tree:

```sh
npm ci
npm run lint
npm run build
git tag -a v1.0.0 -m "Release v1.0.0"
git push origin main
git push origin v1.0.0
```

The tag push starts the Pages workflow. Confirm both build and deploy jobs succeed.
You may then publish a GitHub Release from that existing tag; publishing a Release
is optional and does not trigger a second deployment.

## Subsequent releases

1. Choose a version: patch for fixes, minor for compatible features, major for
   breaking changes.
2. Run one of these commands. It updates both package files without creating a commit or tag:

   ```sh
   npm version patch --no-git-tag-version
   # Or: npm version minor --no-git-tag-version
   # Or: npm version major --no-git-tag-version
   ```

3. Run lint and build, then manually test the UI.
4. Commit both `package.json` and `package-lock.json` with the release changes.
5. Merge to `main`, then tag that exact tested commit using the package version
   (for example `git tag -a v1.1.0 -m "Release v1.1.0"`).
6. Push `main`, then push that specific tag. Never move or reuse a published tag.

For a rollback, revert the affected changes and release a new patch version.
An installed PWA may need to finish its service-worker update and reload before
showing the new version.
