import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// SE-60: nothing Connor's business depends on may need his MacBook to be on or awake.
// The /sell watchdog runs on the VPS (systemd timer); these guards stop a laptop
// scheduler or a Mac-only path from coming back into the ops scripts.
const OPS_FILES = [
  'scripts/sell-watchdog.sh',
  'scripts/test-sell-watchdog.sh',
  'scripts/ops/sell-watchdog-vps.sh',
  'ops/systemd/grayyachts-sell-watchdog.service',
  'ops/systemd/grayyachts-sell-watchdog.timer',
];
const MAC_ONLY: Array<[RegExp, string]> = [
  [/\/Users\/connorgray/i, '/Users/connorgray path'],
  [/launchctl|LaunchAgents/i, 'launchd'],
  [/security find-generic-password/i, 'macOS keychain'],
  [/Library\/Logs/i, '~/Library/Logs'],
];

describe('sell watchdog has no Mac dependency', () => {
  it.each(OPS_FILES)('%s is VPS-only', (file) => {
    const text = readFileSync(file, 'utf8');
    for (const [pattern, label] of MAC_ONLY) {
      expect(text, `${file} references ${label}`).not.toMatch(pattern);
    }
  });

  it('ships no launchd plist under ops/', () => {
    expect(readdirSync('ops').filter((f) => f.endsWith('.plist'))).toEqual([]);
  });

  it('has the VPS timer wired to a 10 minute interval', () => {
    expect(existsSync('ops/systemd/grayyachts-sell-watchdog.timer')).toBe(true);
    expect(readFileSync('ops/systemd/grayyachts-sell-watchdog.timer', 'utf8')).toMatch(/OnUnitActiveSec=10min/);
  });
});
