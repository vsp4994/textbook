import { readFile } from 'node:fs/promises';

const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const expectedTag = `v${packageJson.version}`;
const releaseTag = process.env.GITHUB_REF_NAME;

if (process.env.GITHUB_REF_TYPE !== 'tag' || !/^v\d+\.\d+\.\d+$/.test(releaseTag ?? '')) {
  throw new Error(`Production deployment requires a version tag such as ${expectedTag}.`);
}

if (releaseTag !== expectedTag) {
  throw new Error(`Release tag ${releaseTag} must match package.json version ${expectedTag}.`);
}

console.log(`Verified release ${releaseTag}`);
