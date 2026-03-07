import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChecksumsTxt } from '../server/checksum';
import { getPlatformInfo, normalizeTagToVersion } from '../server/platform';
import { computeReleaseArchiveNameForDebug } from '../server/resolveServer';

test('normalizeTagToVersion strips leading v', () => {
  assert.equal(normalizeTagToVersion('v0.1.2'), '0.1.2');
  assert.equal(normalizeTagToVersion('0.1.2'), '0.1.2');
});

test('parseChecksumsTxt parses common formats', () => {
  const raw = 'abc123  etymon_0.1.0_Linux_x86_64.tar.gz\n' + 'def456 *file.zip\n';
  const m = parseChecksumsTxt(raw);
  assert.equal(m.get('etymon_0.1.0_Linux_x86_64.tar.gz'), 'abc123');
  assert.equal(m.get('*file.zip'), 'def456');
});

test('computeReleaseArchiveNameForDebug uses version (no v prefix)', () => {
  const name = computeReleaseArchiveNameForDebug('v0.1.1', 'Linux', 'x86_64', 'tar.gz');
  assert.equal(name, 'etymon_0.1.1_Linux_x86_64.tar.gz');
});

test('platform info returns deterministic keys', () => {
  const info = getPlatformInfo();
  assert.ok(info.platformKey.length > 0);
  assert.ok(info.binaryName.length > 0);
  assert.ok(info.osTitle.length > 0);
  assert.ok(info.archTitle.length > 0);
});
