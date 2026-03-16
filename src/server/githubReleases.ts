import * as https from 'https';
import { IncomingMessage } from 'http';
import { GitHubRelease } from './types';

interface CacheEntry {
  data: GitHubRelease;
  timestamp: number;
  expiresAt: number;
}

const releaseCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

const getCachedRelease = (cacheKey: string): GitHubRelease | null => {
  const entry = releaseCache.get(cacheKey);
  if (!entry) {
    return null;
  }
  
  if (Date.now() > entry.expiresAt) {
    releaseCache.delete(cacheKey);
    return null;
  }
  
  return entry.data;
};

const setCachedRelease = (cacheKey: string, data: GitHubRelease): void => {
  const now = Date.now();
  releaseCache.set(cacheKey, {
    data,
    timestamp: now,
    expiresAt: now + CACHE_TTL_MS,
  });
};

const makeRequest = (urlString: string, headers: Record<string, string>, redirect = 0, timeout = 45000): Promise<IncomingMessage> => {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      reject(new Error(`Request timeout after ${timeout}ms`));
    }, timeout);

    const urlObject = new URL(urlString);
    const req = https.get(
      {
        protocol: urlObject.protocol,
        hostname: urlObject.hostname,
        path: urlObject.pathname + urlObject.search,
        headers,
        timeout,
      },
      (res) => {
        clearTimeout(timeoutId);
        const statusCode = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(statusCode) && res.headers.location && redirect < 5) {
          res.resume();
          const next = new URL(res.headers.location, urlString).toString();
          makeRequest(next, headers, redirect + 1, timeout).then(resolve, reject);
          return;
        }
        if (statusCode < 200 || statusCode >= 300) {
          res.resume();
          reject(new Error(`Request failed: ${statusCode} ${res.statusMessage ?? ''}`));
          return;
        }
        resolve(res);
      },
    );
    req.on('error', (err) => {
      clearTimeout(timeoutId);
      reject(err);
    });
  });
};

export const fetchJson = async <T>(url: string): Promise<T> => {
  const headers = {
    'User-Agent': 'php-etymon-vscode-extension',
    Accept: 'application/vnd.github+json',
  };
  const res = await makeRequest(url, headers);
  const chunks: Buffer[] = [];
  for await (const chunk of res) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
};

export const fetchRelease = async (repo: string, desiredTag: string | undefined): Promise<GitHubRelease> => {
  const cacheKey = `${repo}:${desiredTag || 'latest'}`;
  
  const cached = getCachedRelease(cacheKey);
  if (cached) {
    return cached;
  }
  
  const base = `https://api.github.com/repos/${repo}/releases`;
  let release: GitHubRelease;
  
  if (desiredTag && desiredTag.length > 0) {
    release = await fetchJson<GitHubRelease>(`${base}/tags/${desiredTag}`);
  } else {
    release = await fetchJson<GitHubRelease>(`${base}/latest`);
  }
  
  setCachedRelease(cacheKey, release);
  return release;
};

export const downloadToFile = async (url: string, destination: string): Promise<void> => {
  const headers = {
    'User-Agent': 'php-etymon-vscode-extension',
    Accept: 'application/octet-stream',
  };
  const res = await makeRequest(url, headers);
  const { createWriteStream } = await import('fs');
  const { pipeline } = await import('stream/promises');
  const fs = await import('fs/promises');
  const path = await import('path');

  await fs.mkdir(path.dirname(destination), { recursive: true });
  await pipeline(res, createWriteStream(destination));
};
