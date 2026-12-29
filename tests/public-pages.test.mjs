import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { build, createServer } from 'vite';

const readProjectFile = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const PUBLIC_PAGES = ['about', 'privacy', 'terms'];
const packageJson = JSON.parse(await readProjectFile('package.json'));
const publicScript = await readProjectFile('public/legal-page.js');

for (const language of ['en', 'fr']) {
  for (const page of PUBLIC_PAGES) {
    test(`${language}/${page} is a single-language public document with contact and base-safe links`, async () => {
      const path = `${language === 'fr' ? 'fr/' : ''}${page}.html`;
      const html = await readProjectFile(`public/${path}`);
      assert.ok(html.includes(`<html lang="${language}">`));
      assert.match(html, /<meta name="viewport"/);
      assert.match(html, /<main id="content">/);
      assert.equal([...html.matchAll(/<article\b/g)].length, 1);
      assert.ok(html.includes(`<article id="${language === 'fr' ? 'francais' : 'english'}" lang="${language}">`));
      assert.ok(!html.includes(`lang="${language === 'fr' ? 'en' : 'fr'}"`));
      assert.match(html, /class="skip-link" href="#content"/);
      assert.match(html, /href="\.\.?\/legal\.css"/);
      assert.match(html, /src="\.\.?\/app-icon-192\.png"/);
      assert.match(html, /src="\.\.?\/legal-page\.js" defer/);
      assert.match(html, /href="mailto:vsp4994@gmail\.com"/);
      const displayedVersions = [...html.matchAll(
        /\b(?:TextBook(?:\s*·)?|Version)\s+(%APP_VERSION%|\d+\.\d+(?:\.\d+)?\b)/g,
      )].map(([, version]) => version);
      assert.deepEqual(displayedVersions, ['%APP_VERSION%', '%APP_VERSION%']);
      if (page !== 'about') {
        assert.ok(html.includes(language === 'fr' ? 'Mise à jour le %RELEASE_DATE%.' : 'Updated %RELEASE_DATE%.'));
      }
      assert.doesNotMatch(html, /accounts\.google\.com\/gsi/);

      for (const [, attribute, url] of html.matchAll(/\b(href|src)="([^"]+)"/g)) {
        if (url.startsWith('#') || url.startsWith('https://') || url.startsWith('mailto:')) continue;
        const target = new URL(url, `https://example.test/textbook/${path}`);
        assert.ok(target.pathname.startsWith('/textbook/'), `${attribute}=${url} must preserve /textbook/`);
        const relativePath = target.pathname.slice('/textbook/'.length);
        if (relativePath && relativePath !== 'legal.css') await readProjectFile(`public/${relativePath}`);
      }
    });
  }
}

test('dev and production HTML render the package version and localized UTC date before JavaScript runs', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'textbook-public-pages-'));
  const outDir = join(directory, 'dist');
  let server;
  t.after(async () => {
    await server?.close();
    await rm(directory, { recursive: true, force: true });
  });

  const startedAt = new Date();
  server = await createServer({
    cacheDir: join(directory, 'vite'),
    server: { host: '127.0.0.1', port: 0, ws: false },
  });
  await server.listen();
  const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/textbook/`;

  await build({ logLevel: 'error', build: { outDir } });
  const finishedAt = new Date();
  const worker = await readFile(join(outDir, 'sw.js'), 'utf8');

  for (const prefix of ['', 'fr/']) {
    const formatDate = new Intl.DateTimeFormat(prefix === 'fr/' ? 'fr-FR' : 'en-GB', {
      dateStyle: 'long',
      timeZone: 'UTC',
    });
    for (const page of PUBLIC_PAGES) {
      const path = `${prefix}${page}.html`;
      const template = await readProjectFile(`public/${path}`);
      // Dev and build may start on different UTC days when running at midnight.
      const expected = [startedAt, finishedAt].map((date) => template
        .replaceAll('%APP_VERSION%', packageJson.version)
        .replaceAll('%RELEASE_DATE%', formatDate.format(date)));
      const response = await fetch(new URL(`${path}?theme=dark&embedded=1`, baseUrl));
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /text\/html/);
      assert.ok(expected.includes(await response.text()), `${path} renders in development`);
      assert.ok(expected.includes(await readFile(join(outDir, path), 'utf8')), `${path} renders in production`);
      assert.ok(worker.includes(`"${path}"`), `${path} is precached`);
    }
  }
});

const runPublicPage = ({
  language = 'en',
  storedLanguage,
  browserLanguage = 'en',
  query = '',
  isStorageBlocked = false,
  isEmbedded = false,
} = {}) => {
  const url = new URL(`https://example.test/textbook/${language === 'fr' ? 'fr/' : ''}privacy.html${query}`);
  const redirects = [];
  const messages = [];
  const listeners = new Map();
  const document = { documentElement: { lang: language, dataset: {} }, querySelectorAll: () => [] };
  const window = {
    location: { href: url.href, origin: url.origin, pathname: url.pathname, search: url.search, replace: (target) => redirects.push(target) },
    matchMedia: () => ({ matches: false }),
    addEventListener: (type, handler) => listeners.set(type, handler),
  };
  window.parent = isEmbedded ? { postMessage: (...args) => messages.push(args) } : window;
  const localStorage = {
    getItem: (key) => {
      if (isStorageBlocked) throw new Error('Storage unavailable');
      return key === 'textbook.language' ? storedLanguage : null;
    },
  };
  runInNewContext(publicScript, { window, document, localStorage, navigator: { language: browserLanguage }, URL, URLSearchParams });
  return { redirects, messages, listeners, document };
};

test('public pages follow remembered global language in both directions', () => {
  assert.equal(runPublicPage({ storedLanguage: 'fr' }).redirects[0], 'https://example.test/textbook/fr/privacy.html');
  assert.equal(runPublicPage({ language: 'fr', storedLanguage: 'en' }).redirects[0], 'https://example.test/textbook/privacy.html');
  assert.equal(runPublicPage({ storedLanguage: 'en' }).redirects.length, 0);
});

test('blocked/invalid preferences fall back to browser language without redirect loops', () => {
  assert.equal(runPublicPage({ isStorageBlocked: true, browserLanguage: 'fr-CA' }).redirects.length, 1);
  assert.equal(runPublicPage({ storedLanguage: 'unexpected', browserLanguage: 'de' }).redirects.length, 0);
  assert.equal(runPublicPage({ language: 'fr', browserLanguage: 'fr-FR' }).redirects.length, 0);
});

test('modal language/theme work without storage and embedded Escape requests dismissal', () => {
  const result = runPublicPage({ language: 'fr', query: '?lang=fr&theme=dark&embedded=1', isStorageBlocked: true, isEmbedded: true });
  assert.equal(result.redirects.length, 0);
  assert.equal(result.document.documentElement.dataset.theme, 'dark');
  assert.equal(result.document.documentElement.dataset.embedded, 'true');
  let wasPrevented = false;
  result.listeners.get('keydown')({ key: 'Escape', preventDefault: () => { wasPrevented = true; } });
  assert.equal(wasPrevented, true);
  assert.equal(result.messages[0][0], 'textbook:close-public-page');
  assert.equal(result.messages[0][1], 'https://example.test');
});

test('desktop header and mobile account actions open the same localized modal', async () => {
  const links = await readProjectFile('src/components/PublicLinks.tsx');
  const app = await readProjectFile('src/App.tsx');
  const panel = await readProjectFile('src/components/SyncPanel.tsx');
  const mobileAccount = await readProjectFile('src/components/MobileSyncAccount.tsx');
  const modal = await readProjectFile('src/components/PublicInformationModal.tsx');
  const translations = await readProjectFile('src/i18n/translations.ts');
  assert.match(panel, /<PublicLinks variant="header"/);
  assert.match(panel, /<MobileSyncAccount\b[^>]*onOpenPublicPage=\{onOpenPublicPage\}/);
  assert.match(mobileAccount, /<PublicLinks variant="menu"/);
  assert.match(app, /<PublicInformationModal page=\{publicPage\}/);
  assert.match(links, /aria-haspopup="dialog"/);
  assert.match(links, /aria-label=\{t\(`legal\.\$\{page\}`\)\}/);
  assert.match(links, /variant === 'menu'\s*\? <Icon/);
  assert.match(modal, /<Modal/);
  assert.match(modal, /useI18n/);
  assert.match(modal, /import\.meta\.env\.BASE_URL/);
  assert.match(modal, /event\.origin === window\.location\.origin/);
  assert.match(modal, /event\.source === frameRef\.current\?\.contentWindow/);
  for (const page of PUBLIC_PAGES) {
    assert.equal(translations.split(`'legal.${page}':`).length - 1, 2);
  }
});

test('production worker precaches localized legal documents and ignores display parameters', async () => {
  const config = await readProjectFile('vite.config.ts');
  assert.match(config, /globPatterns: \['\*\*\/\*\.\{js,css,html,woff2,woff\}'\]/);
  const denylist = config.match(/navigateFallbackDenylist: \[\/(.+)\/\]/);
  assert.ok(denylist);
  const legalNavigationPattern = new RegExp(denylist[1]);
  for (const language of ['', 'fr/']) {
    for (const page of PUBLIC_PAGES) {
      assert.ok(legalNavigationPattern.test(`/textbook/${language}${page}.html`));
      assert.ok(legalNavigationPattern.test(`/textbook/${language}${page}.html?lang=fr&embedded=1`));
    }
  }
  assert.equal(legalNavigationPattern.test('/textbook/'), false);
  assert.match(config, /\(\?:lang\|theme\|embedded\)/);
  assert.match(config, /base: '\/textbook\/'/);
});

test('deployment runs tests before building', async () => {
  const workflow = await readProjectFile('.github/workflows/deploy.yml');
  assert.ok(workflow.indexOf('run: npm test') > 0);
  assert.ok(workflow.indexOf('run: npm test') < workflow.indexOf('run: npm run build'));
});
