import test from 'node:test';
import assert from 'node:assert/strict';
import { getStoragePaths } from '../server/storage';
import * as path from 'path';

test('getStoragePaths returns correct structure', () => {
  const basePath = '/test/storage';
  const platformKey = 'linux-x64';
  const binaryName = 'php-etymon';
  
  const paths = getStoragePaths(basePath, platformKey, binaryName);
  
  assert.ok(paths.platformCurrentDir.includes(platformKey), 'platformCurrentDir should include platformKey');
  assert.ok(paths.currentBinaryPath.includes(binaryName), 'currentBinaryPath should include binaryName');
  assert.ok(paths.currentMetadataPath.endsWith('INSTALL.json'), 'currentMetadataPath should end with INSTALL.json');
});

test('getStoragePaths uses path.join correctly', () => {
  const basePath = '/test/storage';
  const platformKey = 'darwin-arm64';
  const binaryName = 'php-etymon';
  
  const paths = getStoragePaths(basePath, platformKey, binaryName);
  
  assert.strictEqual(paths.platformCurrentDir, path.join(basePath, 'server', 'current', platformKey));
  assert.strictEqual(paths.currentBinaryPath, path.join(basePath, 'server', 'current', platformKey, binaryName));
  assert.strictEqual(paths.currentMetadataPath, path.join(basePath, 'server', 'current', platformKey, 'INSTALL.json'));
});

test('getStoragePaths handles different platform keys', () => {
  const basePath = '/test';
  const binaryName = 'php-etymon';
  
  const platforms = ['linux-x64', 'darwin-arm64', 'win32-x64'];
  
  for (const platformKey of platforms) {
    const paths = getStoragePaths(basePath, platformKey, binaryName);
    assert.ok(paths.platformCurrentDir.includes(platformKey));
  }
});
