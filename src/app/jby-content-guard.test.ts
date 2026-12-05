import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, extname, basename } from 'node:path';

// SE-51: guard against Jeff Brown Yachts / JBY co-branding and the retired
// grayyachts@gmail.com address leaking back into src/, content/ or public/.

const TEXT_EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.json', '.html', '.txt', '.xml', '.css', '.md', '.svg'];

const BANNED: [RegExp, string][] = [
  [/jeff\s*brown/i, 'jeff brown'],
  [/jeffbrownyachts/i, 'jeffbrownyachts'],
  [/\bjby\b/i, 'jby'],
  [/logo-jby/i, 'logo-jby'],
  [/jeff-brown-yachts/i, 'jeff-brown-yachts'],
  [/grayyachts@gmail\.com/i, 'grayyachts@gmail.com'],
];

const BANNED_NAME = /jby|jeff-?brown/i;

function isTestFile(path: string) {
  return /\.test\.tsx?$/.test(path);
}

function collectAllFiles(dir: string, files: string[] = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) collectAllFiles(full, files);
    else files.push(full);
  }
  return files;
}

const ALL_FILES = ['src', 'content', 'public'].flatMap((root) => collectAllFiles(root));
const TEXT_FILES = ALL_FILES.filter((f) => TEXT_EXTENSIONS.includes(extname(f)) && !isTestFile(f));
const CONTENT_AND_PUBLIC_FILES = ['content', 'public'].flatMap((root) => collectAllFiles(root));

describe('src/, content/ and public/ have no Jeff Brown Yachts / JBY branding or the retired grayyachts@gmail.com address', () => {
  it.each(TEXT_FILES)('%s is clean', (file) => {
    const text = readFileSync(file, 'utf8');
    for (const [pattern, label] of BANNED) {
      expect(text, `${file} contains banned string "${label}"`).not.toMatch(pattern);
    }
  });
});

describe('retired JBY assets stay deleted', () => {
  it('content/yachts/jby-inventory.json does not exist', () => {
    expect(existsSync('content/yachts/jby-inventory.json')).toBe(false);
  });

  it('public/sell/img/logo-jby.png does not exist', () => {
    expect(existsSync('public/sell/img/logo-jby.png')).toBe(false);
  });
});

describe('no content/ or public/ file is named after Jeff Brown Yachts / JBY', () => {
  it.each(CONTENT_AND_PUBLIC_FILES)('%s has a clean filename', (file) => {
    expect(BANNED_NAME.test(basename(file)), `${file} has a banned filename`).toBe(false);
  });
});

// SE-57: alert recipients, the Craigslist signature and the newsletter image credits
// must not name Jeff Brown Yachts either.
const SE57_SCRIPT_FILES = [
  'scripts/sell-watchdog.sh',
  'scripts/ops/vps-health.py',
  'scripts/hermes-newsletter/newsletter.py',
  'scripts/craigslist-drafts.ts',
  'docs/newsletter-brokerage-images.json',
];

describe('ops alert scripts, Craigslist signature and newsletter credits are Gray Yachts only', () => {
  it.each(SE57_SCRIPT_FILES)('%s is clean', (file) => {
    const text = readFileSync(file, 'utf8');
    for (const [pattern, label] of BANNED) {
      expect(text, `${file} contains banned string "${label}"`).not.toMatch(pattern);
    }
  });
});
