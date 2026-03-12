import * as crypto from 'crypto';
import { createReadStream } from 'fs';

export const sha256File = (filePath: string): Promise<string> => {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const reader = createReadStream(filePath);
    reader.on('data', (chunk: string | Buffer) => hash.update(chunk));
    reader.on('end', () => resolve(hash.digest('hex')));
    reader.on('error', reject);
  });
};

export const parseChecksumsTxt = (raw: string): Map<string, string> => {
  const m = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const parts = trimmed.split(/\s+/);
    if (parts.length < 2) {
      continue;
    }
    const checksum = parts[0];
    const name = parts[parts.length - 1];
    if (checksum && name) {
      m.set(name, checksum);
    }
  }
  return m;
};
