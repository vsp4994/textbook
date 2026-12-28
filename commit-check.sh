#!/bin/sh
set -eu

if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
  echo "Usage: commit-check.sh <commit-message-file>" >&2
  exit 1
fi

commit_subject=$(head -n 1 "$1")
pattern='^(feat|fix|config|wip|refacto|test): .+'

echo "🔍 Checking commit message..."

if printf '%s\n' "$commit_subject" | grep -Eq "$pattern"; then
  echo "✅ Commit message format valid"
  exit 0
fi

if ! printf '%s\n' "$commit_subject" | grep -Eq '^tag: v[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "❌ Invalid commit message: $commit_subject" >&2
  echo "Expected: feat|fix|config|wip|refacto|test: your message" >&2
  echo "Release commits: tag: v2026.51.5" >&2
  exit 1
fi

release_version=${commit_subject#tag: v}

# Read the index, not working files: only staged content will enter the commit.
node --input-type=module - "$release_version" <<'NODE'
import { execFileSync } from 'node:child_process';

const version = process.argv[2];
const requiredFiles = [
  'package.json',
  'package-lock.json',
  'docs/releases.md',
  'docs/production-readiness.md',
];
const publicPages = [
  'public/about.html',
  'public/privacy.html',
  'public/terms.html',
  'public/fr/about.html',
  'public/fr/privacy.html',
  'public/fr/terms.html',
];
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });

try {
  const changedFiles = new Set(
    git('diff', '--cached', '--name-only', '--diff-filter=AM', '-z').split('\0'),
  );
  const errors = [];
  for (const path of requiredFiles) {
    if (!changedFiles.has(path)) {
      errors.push(`${path}: must be changed and staged for this release.`);
      continue;
    }

    const content = git('show', `:${path}`);
    if (path === 'package.json' || path === 'package-lock.json') {
      const manifest = JSON.parse(content);
      if (manifest.version !== version) {
        errors.push(`${path}: version must be ${version}.`);
      }
      if (path === 'package-lock.json' && manifest.packages?.['']?.version !== version) {
        errors.push(`${path}: packages[""].version must be ${version}.`);
      }
      continue;
    }

    if (path === 'docs/releases.md') {
      if (!content.includes(`The current application version is **${version}**`)) {
        errors.push(`${path}: current application version must be ${version}.`);
      }
      if (!content.split(/\r?\n/).includes(`## Release ${version}`)) {
        errors.push(`${path}: missing "## Release ${version}" heading.`);
      }
      continue;
    }

    if (!content.split(/\r?\n/).includes(`# Public availability — ${version}`)) {
      errors.push(`${path}: public availability heading must use ${version}.`);
    }
  }

  for (const path of publicPages) {
    const displayedVersions = [...git('show', `:${path}`).matchAll(
      /\b(?:TextBook(?:\s*·)?|Version)\s+(%APP_VERSION%|\d+\.\d+(?:\.\d+)?\b)/g,
    )];
    if (displayedVersions.length === 0 || displayedVersions.some((match) => match[1] !== '%APP_VERSION%')) {
      errors.push(`${path}: every displayed application version must use %APP_VERSION%.`);
    }
  }

  if (errors.length > 0) {
    console.error(`❌ Release v${version} is not ready:\n${errors.map((error) => `- ${error}`).join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log(`✅ Staged release files match v${version}; public pages use the package version.`);
    console.log(`After committing, create and push v${version}; deployment verifies the actual tag.`);
  }
} catch (error) {
  console.error(`❌ Release check failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
  process.exitCode = 1;
}
NODE
