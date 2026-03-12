import test from 'node:test';
import assert from 'node:assert/strict';
import { getPlatformInfo } from '../server/platform';

test('getPlatformInfo returns valid platform information', () => {
  const info = getPlatformInfo();
  
  assert.ok(info.platformKey, 'platformKey should not be empty');
  assert.ok(info.binaryName, 'binaryName should not be empty');
  assert.ok(info.osTitle, 'osTitle should not be empty');
  assert.ok(info.archTitle, 'archTitle should not be empty');
  assert.ok(info.archiveExt, 'archiveExt should not be empty');
  
  assert.ok(['tar.gz', 'zip'].includes(info.archiveExt), 'archiveExt should be tar.gz or zip');
});

test('getPlatformInfo binary name has correct extension on Windows', () => {
  const info = getPlatformInfo();
  
  if (process.platform === 'win32') {
    assert.ok(info.binaryName.endsWith('.exe'), 'Windows binary should end with .exe');
  } else {
    assert.ok(!info.binaryName.endsWith('.exe'), 'Non-Windows binary should not end with .exe');
  }
});

test('getPlatformInfo returns consistent results', () => {
  const info1 = getPlatformInfo();
  const info2 = getPlatformInfo();
  
  assert.strictEqual(info1.platformKey, info2.platformKey);
  assert.strictEqual(info1.binaryName, info2.binaryName);
  assert.strictEqual(info1.osTitle, info2.osTitle);
  assert.strictEqual(info1.archTitle, info2.archTitle);
  assert.strictEqual(info1.archiveExt, info2.archiveExt);
});
