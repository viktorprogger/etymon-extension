import test from 'node:test';
import assert from 'node:assert/strict';
import { computeReleaseArchiveNameForDebug } from '../server/resolveServer';

test('computeReleaseArchiveNameForDebug strips v prefix from tag', () => {
  const name = computeReleaseArchiveNameForDebug('v1.2.3', 'Linux', 'x86_64', 'tar.gz');
  assert.strictEqual(name, 'etymon_1.2.3_Linux_x86_64.tar.gz');
});

test('computeReleaseArchiveNameForDebug handles tag without v', () => {
  const name = computeReleaseArchiveNameForDebug('1.2.3', 'Linux', 'x86_64', 'tar.gz');
  assert.strictEqual(name, 'etymon_1.2.3_Linux_x86_64.tar.gz');
});

test('computeReleaseArchiveNameForDebug handles Windows zip', () => {
  const name = computeReleaseArchiveNameForDebug('v0.5.0', 'Windows', 'x86_64', 'zip');
  assert.strictEqual(name, 'etymon_0.5.0_Windows_x86_64.zip');
});

test('computeReleaseArchiveNameForDebug handles Darwin arm64', () => {
  const name = computeReleaseArchiveNameForDebug('v2.0.0', 'Darwin', 'arm64', 'tar.gz');
  assert.strictEqual(name, 'etymon_2.0.0_Darwin_arm64.tar.gz');
});

test('computeReleaseArchiveNameForDebug format consistency', () => {
  const name1 = computeReleaseArchiveNameForDebug('v1.0.0', 'Linux', 'x86_64', 'tar.gz');
  const name2 = computeReleaseArchiveNameForDebug('1.0.0', 'Linux', 'x86_64', 'tar.gz');
  assert.strictEqual(name1, name2, 'Should produce same name regardless of v prefix');
});
