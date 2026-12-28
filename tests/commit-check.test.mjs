import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const checkPath = fileURLToPath(new URL('../commit-check.sh', import.meta.url));
const VERSION = '2026.51.5';
const createFixture = async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'textbook-commit-check-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' });
  git('init', '--quiet');
  const write = async (path, content) => {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  };
  const check = async (subject) => {
    await write('message', subject);
    return spawnSync('sh', [checkPath, join(directory, 'message')], {
      cwd: directory,
      encoding: 'utf8',
    });
  };
  const stageRelease = async () => {
    for (const language of ['', 'fr/']) {
      for (const page of ['about', 'privacy', 'terms']) {
        await write(`public/${language}${page}.html`, 'Version %APP_VERSION%. TextBook · %APP_VERSION%');
      }
    }
    git('add', 'public');
    git('-c', 'user.name=Hook Test', '-c', 'user.email=hook-test@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '-qm', 'test: add public templates');
    await write('package.json', JSON.stringify({ version: VERSION }));
    await write('package-lock.json', JSON.stringify({
      version: VERSION,
      packages: { '': { version: VERSION } },
    }));
    await write('docs/releases.md', `The current application version is **${VERSION}**\n## Release ${VERSION}\n## Release 2026.51.4`);
    await write('docs/production-readiness.md', `# Public availability — ${VERSION}`);
    git('add', 'package.json', 'package-lock.json', 'docs');
  };
  return { directory, git, write, check, stageRelease };
};

test('normal commits validate only the subject and allow message bodies', async (context) => {
  const fixture = await createFixture(context);
  for (const type of ['feat', 'fix', 'config', 'wip', 'refacto', 'test']) {
    const result = await fixture.check(`${type}: a change\n\nMore details`);
    assert.equal(result.status, 0, result.stderr);
  }
  for (const subject of ['unknown: change', 'fix:', 'bad subject\nfix: valid body', 'tag: xxxx', 'tag: v2026.51.5 extra']) {
    assert.equal((await fixture.check(subject)).status, 1, subject);
  }
});

test('release commits require the package files and release docs to be staged', async (context) => {
  const fixture = await createFixture(context);
  await fixture.stageRelease();
  fixture.git('reset', '--quiet', 'HEAD', '--', 'package.json', 'docs/releases.md');
  const result = await fixture.check(`tag: v${VERSION}`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /package\.json: must be changed and staged/);
  assert.match(result.stderr, /docs\/releases\.md: must be changed and staged/);
});

test('release passes with unchanged templates and uses staged files over working files', async (context) => {
  const fixture = await createFixture(context);
  await fixture.stageRelease();
  await fixture.write('package.json', '{"version":"wrong"}');
  const result = await fixture.check(`tag: v${VERSION}`);
  assert.equal(result.status, 0, result.stderr);
});

test('unstaged fixes cannot hide mismatched staged versions', async (context) => {
  const fixture = await createFixture(context);
  await fixture.stageRelease();
  await fixture.write('public/fr/about.html', 'Version %APP_VERSION%. TextBook · 2026.51.4');
  fixture.git('add', 'public/fr/about.html');
  await fixture.write('public/fr/about.html', 'Version %APP_VERSION%. TextBook · %APP_VERSION%');
  const result = await fixture.check(`tag: v${VERSION}`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /public\/fr\/about\.html: every displayed application version must use %APP_VERSION%/);
});

test('release check catches nested lockfile and current documentation mismatches', async (context) => {
  const fixture = await createFixture(context);
  await fixture.stageRelease();
  await fixture.write('package-lock.json', JSON.stringify({
    version: VERSION,
    packages: { '': { version: '2026.51.4' } },
  }));
  await fixture.write('docs/releases.md', `The current application version is **2026.51.4**\n## Release ${VERSION}`);
  await fixture.write('docs/production-readiness.md', '# Public availability — 2026.51.4');
  fixture.git('add', 'package-lock.json', 'docs');
  const result = await fixture.check(`tag: v${VERSION}`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /packages\[""\]\.version/);
  assert.match(result.stderr, /current application version must be/);
  assert.match(result.stderr, /public availability heading must use/);
});

test('release check rejects malformed JSON without accepting the commit', async (context) => {
  const fixture = await createFixture(context);
  await fixture.stageRelease();
  await fixture.write('package.json', '{');
  fixture.git('add', 'package.json');
  const result = await fixture.check(`tag: v${VERSION}`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Release check failed/);
});

test('installed commit-msg hook blocks an invalid real commit', async (context) => {
  const fixture = await createFixture(context);
  await copyFile(checkPath, join(fixture.directory, 'commit-check.sh'));
  fixture.git('config', 'core.hooksPath', fileURLToPath(new URL('../.githooks', import.meta.url)));
  fixture.git('config', 'user.name', 'Hook Test');
  fixture.git('config', 'user.email', 'hook-test@example.invalid');
  await fixture.write('example.txt', 'example');
  fixture.git('add', 'example.txt');
  const rejected = spawnSync('git', ['commit', '-m', 'invalid message'], {
    cwd: fixture.directory,
    encoding: 'utf8',
  });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /Invalid commit message/);
  fixture.git('-c', 'commit.gpgsign=false', 'commit', '-m', 'test: valid message');
  assert.equal(fixture.git('log', '-1', '--format=%s').trim(), 'test: valid message');
});
