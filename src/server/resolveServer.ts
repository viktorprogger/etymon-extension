import * as path from 'path';
import { ResolvedServer } from './types';
import { canUseDevGoRun } from './devGoRun';
import { ensureDownloadedBinary, getCurrentDownloadedBinary } from './downloadedBinary';
import { hardcodedDevRoot } from './platform';
import { pathExists } from './storage';

export type ResolveServerConfig = {
  serverRoot: string;
  serverPath: string;
  globalStorageFsPath: string;
  autoUpdate: boolean;
  pinnedVersion?: string;
  repo?: string;
  channel?: 'stable';
};

export const resolveServerBlocking = async (cfg: ResolveServerConfig, log: (msg: string) => void): Promise<ResolvedServer | undefined> => {
  const goRunRoot = cfg.serverRoot.length > 0 ? cfg.serverRoot : hardcodedDevRoot();
  if (await canUseDevGoRun(goRunRoot)) {
    log(`Using go run with root: ${goRunRoot}`);
    return { source: 'dev-go-run', command: 'go', args: ['run', '.'], cwd: goRunRoot, version: 'dev' };
  }

  if (cfg.serverPath.length > 0 && (await pathExists(cfg.serverPath))) {
    log(`Using configured serverPath: ${cfg.serverPath}`);
    return { source: 'configured-path', command: cfg.serverPath, args: [], path: cfg.serverPath };
  }

  const ensured = await ensureDownloadedBinary(
    cfg.globalStorageFsPath,
    {
      autoUpdate: cfg.autoUpdate,
      pinnedVersion: cfg.pinnedVersion,
      repo: cfg.repo,
      channel: cfg.channel,
    },
    log,
    'blocking',
  );

  if (!ensured) {
    return undefined;
  }

  return { source: 'downloaded', command: ensured.binaryPath, args: [], path: ensured.binaryPath, version: ensured.metadata?.version };
};

export const maybeStartBackgroundUpdate = async (
  cfg: ResolveServerConfig,
  log: (msg: string) => void,
  onNewVersion: (version: string | undefined) => void,
): Promise<void> => {
  const goRunRoot = cfg.serverRoot.length > 0 ? cfg.serverRoot : hardcodedDevRoot();
  if (await canUseDevGoRun(goRunRoot)) {
    return;
  }
  if (cfg.serverPath.length > 0 && (await pathExists(cfg.serverPath))) {
    return;
  }

  const current = await getCurrentDownloadedBinary(cfg.globalStorageFsPath);
  if (!current.binaryPath) {
    return;
  }

  const hasPinned = Boolean(cfg.pinnedVersion && cfg.pinnedVersion.trim().length > 0);
  if (!hasPinned && !cfg.autoUpdate) {
    return;
  }

  const ensured = await ensureDownloadedBinary(
    cfg.globalStorageFsPath,
    {
      autoUpdate: cfg.autoUpdate,
      pinnedVersion: cfg.pinnedVersion,
      repo: cfg.repo,
      channel: cfg.channel,
    },
    log,
    'non-blocking',
  );

  if (!ensured || !ensured.didInstall) {
    return;
  }

  onNewVersion(ensured.metadata?.version);
};

export const getDownloadedServerStatus = async (globalStorageFsPath: string): Promise<{ binaryPath?: string; version?: string }> => {
  const current = await getCurrentDownloadedBinary(globalStorageFsPath);
  return { binaryPath: current.binaryPath, version: current.metadata?.version };
};

export const computeReleaseArchiveNameForDebug = (tag: string, osTitle: string, archTitle: string, ext: string): string => {
  const version = tag.startsWith('v') ? tag.slice(1) : tag;
  return `etymon_${version}_${osTitle}_${archTitle}.${ext}`;
};
