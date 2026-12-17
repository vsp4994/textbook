import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const readProjectFile = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('JSON import is shown only in development or for the approved account', async () => {
  const app = await readProjectFile('src/App.tsx');
  assert.match(
    app,
    /const showImportFeature =\s*import\.meta\.env\.DEV \|\| currentUser\?\.emailAddress === 'vsp4994@gmail\.com';/,
  );
  assert.match(app, /\{showImportFeature && \(\s*<>\s*<input[\s\S]*?onChange=\{handleImportJson\}[\s\S]*?t\('app\.importJson'\)/);
  assert.doesNotMatch(app, /\{!showImportFeature &&/);
});

test('sidebar shows dev_mode only in development and retains the production version', async () => {
  const sidebar = await readProjectFile('src/components/ListSidebar.tsx');
  assert.ok(sidebar.includes("import.meta.env.DEV ? 'dev_mode' : `v${__APP_VERSION__}`"));
  assert.ok(sidebar.includes("import.meta.env.DEV ? 'dev_mode' : t('app.version'"));
});

test('desktop search sits between balanced account and preference columns', async () => {
  const panel = await readProjectFile('src/components/SyncPanel.tsx');
  const styles = await readProjectFile('src/styles.scss');
  const mobileStyles = await readProjectFile('src/_search-floating.scss');
  assert.ok(panel.indexOf('className="sync-panel__account"') < panel.indexOf('<GlobalSearch '));
  assert.ok(panel.indexOf('<GlobalSearch ') < panel.indexOf('className="sync-panel__preferences"'));
  assert.match(styles, /grid-template-columns: minmax\(0, 1fr\) auto minmax\(0, 1fr\)/);
  assert.match(mobileStyles, /@media \(max-width: 600px\)/);
  assert.match(mobileStyles, /\.app-header \.global-search\s*\{\s*display: none;/);
});

test('mobile sync controls align to the right beside the language switcher', async () => {
  const styles = await readProjectFile('src/styles.scss');
  assert.match(styles, /@media \(max-width: 600px\)\s*\{\s*\.sync-controls\s*\{\s*margin-left: auto;/);
});
