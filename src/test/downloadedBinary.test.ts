import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChecksumsTxt } from '../server/checksum';
import { normalizeTagToVersion } from '../server/platform';

test('parseChecksumsTxt handles empty input', () => {
  const result = parseChecksumsTxt('');
  assert.strictEqual(result.size, 0);
});

test('parseChecksumsTxt handles whitespace-only input', () => {
  const result = parseChecksumsTxt('   \n  \n  ');
  assert.strictEqual(result.size, 0);
});

test('parseChecksumsTxt handles multiple entries', () => {
  const input = `abc123  file1.tar.gz
def456  file2.zip
789ghi  file3.tar.gz`;
  const result = parseChecksumsTxt(input);
  assert.strictEqual(result.size, 3);
  assert.strictEqual(result.get('file1.tar.gz'), 'abc123');
  assert.strictEqual(result.get('file2.zip'), 'def456');
  assert.strictEqual(result.get('file3.tar.gz'), '789ghi');
});

test('parseChecksumsTxt handles asterisk prefix', () => {
  const input = 'abc123 *file.zip';
  const result = parseChecksumsTxt(input);
  assert.strictEqual(result.get('*file.zip'), 'abc123');
});

test('parseChecksumsTxt handles extra whitespace', () => {
  const input = '  abc123    file.tar.gz  ';
  const result = parseChecksumsTxt(input);
  assert.strictEqual(result.get('file.tar.gz'), 'abc123');
});

test('parseChecksumsTxt skips malformed lines', () => {
  const input = `abc123  file1.tar.gz
invalid-line-no-space
def456  file2.zip`;
  const result = parseChecksumsTxt(input);
  assert.strictEqual(result.size, 2);
  assert.strictEqual(result.get('file1.tar.gz'), 'abc123');
  assert.strictEqual(result.get('file2.zip'), 'def456');
});

test('normalizeTagToVersion removes v prefix', () => {
  assert.strictEqual(normalizeTagToVersion('v1.2.3'), '1.2.3');
  assert.strictEqual(normalizeTagToVersion('v0.0.1'), '0.0.1');
});

test('normalizeTagToVersion preserves version without v', () => {
  assert.strictEqual(normalizeTagToVersion('1.2.3'), '1.2.3');
  assert.strictEqual(normalizeTagToVersion('0.0.1'), '0.0.1');
});

test('normalizeTagToVersion handles edge cases', () => {
  assert.strictEqual(normalizeTagToVersion('v'), '');
  assert.strictEqual(normalizeTagToVersion(''), '');
  assert.strictEqual(normalizeTagToVersion('vv1.2.3'), 'v1.2.3');
});
