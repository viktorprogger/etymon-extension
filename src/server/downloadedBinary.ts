import * as fs from 'fs/promises';
import * as path from 'path';
import tar from 'tar';
import extract from 'extract-zip';
import { downloadToFile, fetchRelease } from './githubReleases';
import { parseChecksumsTxt, sha256File } from './checksum';
import { getPlatformInfo, normalizeTagToVersion } from './platform';
import { GitHubRelease, InstallMetadata } from './types';
import { getStoragePaths, pathExists, readInstallMetadata, writeInstallMetadata } from './storage';

const defaultRepo = 'viktorprogger/etymon';

export type DownloadConfig = {
  autoUpdate: boolean;
  pinnedVersion?: string;
  repo?: string;
  channel?: 'stable';
};

export type EnsureBinaryResult = {
  binaryPath: string;
  metadata?: InstallMetadata;
  didInstall: boolean;
};

const findBinaryInDir = async (dir: string, binaryName: string, maxDepth = 5, currentDepth = 0): Promise<string | undefined> => {
  if (currentDepth >= maxDepth) {
    return undefined;
  }
  
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === binaryName) {
      return entryPath;
    }
    if (entry.isDirectory()) {
      const nested = await findBinaryInDir(entryPath, binaryName, maxDepth, currentDepth + 1);
      if (nested) {
        return nested;
      }
    }
  }
  return undefined;
};

const resolveRelease = async (cfg: DownloadConfig): Promise<{ release: GitHubRelease; repo: string }> => {
  const repo = cfg.repo && cfg.repo.trim().length > 0 ? cfg.repo.trim() : defaultRepo;
  const desiredTag = cfg.pinnedVersion && cfg.pinnedVersion.trim().length > 0 ? cfg.pinnedVersion.trim() : undefined;
  const release = await fetchRelease(repo, desiredTag);
  return { release, repo };
};

// The Darwin build job uploads its checksums separately, so merge every checksum
// file shipped with the release before looking up an archive. Later files win.
export const mergeChecksumTexts = (texts: string[]): Map<string, string> => {
  const merged = new Map<string, string>();
  for (const text of texts) {
    for (const [name, checksum] of parseChecksumsTxt(text)) {
      merged.set(name, checksum);
    }
  }
  return merged;
};

const computeArchiveName = (tag: string, osTitle: string, archTitle: string, archiveExt: string): { archiveName: string; version: string } => {
  const version = normalizeTagToVersion(tag);
  return { archiveName: `php-etymon_${version}_${osTitle}_${archTitle}.${archiveExt}`, version };
};

const ensureInstalledRelease = async (
  globalStorageFsPath: string,
  platformKey: string,
  binaryName: string,
  repo: string,
  release: GitHubRelease,
): Promise<{ binaryPath: string; metadata: InstallMetadata }> => {
  const platform = getPlatformInfo();
  const { archiveName, version } = computeArchiveName(release.tag_name, platform.osTitle, platform.archTitle, platform.archiveExt);

  const checksumAssets = release.assets.filter(
    (a) => a.name === 'checksums.txt' || a.name === 'checksums-darwin.txt',
  );
  const archiveAsset = release.assets.find((a) => a.name === archiveName);
  if (checksumAssets.length === 0 || !archiveAsset) {
    throw new Error(`Release assets missing for ${archiveName}`);
  }

  const releaseDir = path.join(globalStorageFsPath, 'server', 'releases', version, platformKey);
  const installBinaryPath = path.join(releaseDir, binaryName);
  const installMetadataPath = path.join(releaseDir, 'INSTALL.json');

  const existing = await readInstallMetadata(installMetadataPath);
  if (existing && (await pathExists(installBinaryPath))) {
    return { binaryPath: installBinaryPath, metadata: existing };
  }

  await fs.mkdir(releaseDir, { recursive: true });

  const archivePath = path.join(releaseDir, archiveName);
  const checksumPaths: string[] = [];
  const checksumTexts: string[] = [];

  await downloadToFile(archiveAsset.browser_download_url, archivePath);
  for (const asset of checksumAssets) {
    const checksumPath = path.join(releaseDir, asset.name);
    await downloadToFile(asset.browser_download_url, checksumPath);
    checksumPaths.push(checksumPath);
    checksumTexts.push(await fs.readFile(checksumPath, 'utf8'));
  }

  const checksums = mergeChecksumTexts(checksumTexts);
  const expected = checksums.get(archiveName);
  if (!expected) {
    throw new Error('Checksum entry not found');
  }

  const actual = await sha256File(archivePath);
  if (actual.toLowerCase() !== expected.toLowerCase()) {
    throw new Error('Checksum mismatch for downloaded archive');
  }

  const extractDir = path.join(releaseDir, 'tmp-extract');
  await fs.rm(extractDir, { recursive: true, force: true });
  await fs.mkdir(extractDir, { recursive: true });

  try {
    if (platform.archiveExt === 'zip') {
      await extract(archivePath, { dir: extractDir });
    } else {
      await tar.x({ file: archivePath, cwd: extractDir });
    }

    const locatedBinary = await findBinaryInDir(extractDir, binaryName);
    if (!locatedBinary) {
      throw new Error('Extracted binary not found');
    }

    // Extract directly to current path to avoid double copy
    const paths = getStoragePaths(globalStorageFsPath, platform.platformKey, platform.binaryName);
    await fs.mkdir(paths.platformCurrentDir, { recursive: true });
    await fs.copyFile(locatedBinary, paths.currentBinaryPath);
    if (process.platform !== 'win32') {
      await fs.chmod(paths.currentBinaryPath, 0o755);
    }

    const metadata: InstallMetadata = {
      version,
      platformKey,
      checksum: expected,
      installedAt: new Date().toISOString(),
      archiveName,
      repo,
      tag: release.tag_name,
    };

    await writeInstallMetadata(paths.currentMetadataPath, metadata);

    return { binaryPath: paths.currentBinaryPath, metadata };
  } finally {
    // Always clean up temporary files
    await fs.rm(archivePath, { force: true }).catch(() => {});
    for (const checksumPath of checksumPaths) {
      await fs.rm(checksumPath, { force: true }).catch(() => {});
    }
    await fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
  }
};

export const getCurrentDownloadedBinary = async (globalStorageFsPath: string): Promise<{ binaryPath?: string; metadata?: InstallMetadata }> => {
  const platform = getPlatformInfo();
  const paths = getStoragePaths(globalStorageFsPath, platform.platformKey, platform.binaryName);

  const metadata = await readInstallMetadata(paths.currentMetadataPath);
  const exists = await pathExists(paths.currentBinaryPath);
  if (!exists) {
    return { metadata };
  }
  return { binaryPath: paths.currentBinaryPath, metadata };
};


export const ensureDownloadedBinary = async (
  globalStorageFsPath: string,
  cfg: DownloadConfig,
  log: (msg: string) => void,
  mode: 'blocking' | 'non-blocking',
): Promise<EnsureBinaryResult | undefined> => {
  const platform = getPlatformInfo();

  const current = await getCurrentDownloadedBinary(globalStorageFsPath);
  if (mode === 'non-blocking' && !current.binaryPath) {
    return undefined;
  }

  const hasPinned = Boolean(cfg.pinnedVersion && cfg.pinnedVersion.trim().length > 0);
  const canUpdate = hasPinned || cfg.autoUpdate;

  if (!canUpdate && current.binaryPath) {
    return { binaryPath: current.binaryPath, metadata: current.metadata, didInstall: false };
  }

  let resolved: { release: GitHubRelease; repo: string };
  try {
    resolved = await resolveRelease(cfg);
  } catch (e) {
    log(`Failed to fetch release info: ${e}`);
    if (current.binaryPath) {
      return { binaryPath: current.binaryPath, metadata: current.metadata, didInstall: false };
    }
    return undefined;
  }

  const releaseTag = resolved.release.tag_name;
  const releaseVersion = normalizeTagToVersion(releaseTag);
  if (!hasPinned && current.metadata?.version === releaseVersion && current.binaryPath) {
    return { binaryPath: current.binaryPath, metadata: current.metadata, didInstall: false };
  }
  if (hasPinned && current.metadata?.tag === releaseTag && current.binaryPath) {
    return { binaryPath: current.binaryPath, metadata: current.metadata, didInstall: false };
  }

  try {
    log(`Installing server ${releaseTag} for ${platform.platformKey}...`);
    const installed = await ensureInstalledRelease(globalStorageFsPath, platform.platformKey, platform.binaryName, resolved.repo, resolved.release);

    const updated = await getCurrentDownloadedBinary(globalStorageFsPath);
    if (!updated.binaryPath) {
      throw new Error('Current binary missing after install');
    }

    return { binaryPath: updated.binaryPath, metadata: updated.metadata, didInstall: true };
  } catch (e) {
    log(`Failed to download/install server: ${e}`);
    if (current.binaryPath) {
      return { binaryPath: current.binaryPath, metadata: current.metadata, didInstall: false };
    }
    return undefined;
  }
};
