import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// SE-49: the public contact email is connor@grayyachts.com, not the old
// grayyachts@gmail.com inbox. Guards against the old address leaking back
// into public marketing pages or shared marketing/campaign-data code.

const OLD_EMAIL = /grayyachts@gmail\.com/;

function collectFiles(dir: string, files: string[] = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) collectFiles(full, files);
    else if (/\.tsx?$/.test(entry)) files.push(full);
  }
  return files;
}

function assertClean(path: string) {
  const content = readFileSync(path, 'utf8');
  expect(content, `${path} contains the old public contact address`).not.toMatch(OLD_EMAIL);
}

describe('public marketing pages do not reference the old contact email', () => {
  const files = collectFiles('src/app/(marketing)');
  it.each(files)('%s is clean', (file) => {
    assertClean(file);
  });
});

describe('marketing components do not reference the old contact email', () => {
  const files = collectFiles('src/components/marketing');
  it.each(files)('%s is clean', (file) => {
    assertClean(file);
  });
});

describe('campaign yacht data does not reference the old contact email', () => {
  it('src/lib/campaign-yachts.ts is clean', () => {
    assertClean('src/lib/campaign-yachts.ts');
  });
});
