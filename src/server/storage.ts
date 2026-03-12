import * as fs from 'fs/promises';
import * as path from 'path';
import { InstallMetadata } from './types';

function isInstallMetadata(obj: unknown): obj is InstallMetadata {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    typeof (obj as InstallMetadata).version === 'string' &&
    typeof (obj as InstallMetadata).platformKey === 'string' &&
    typeof (obj as InstallMetadata).checksum === 'string' &&
    typeof (obj as InstallMetadata).installedAt === 'string' &&
    typeof (obj as InstallMetadata).archiveName === 'string' &&
    typeof (obj as InstallMetadata).repo === 'string' &&
    typeof (obj as InstallMetadata).tag === 'string'
  );
}

export type StoragePaths = {
  baseDir: string;
  releasesDir: string;
  currentDir: string;
  platformCurrentDir: string;
  currentBinaryPath: string;
  currentMetadataPath: string;
};

export const getStoragePaths = (globalStorageFsPath: string, platformKey: string, binaryName: string): StoragePaths => {
  const baseDir = path.join(globalStorageFsPath, 'server');
  const releasesDir = path.join(baseDir, 'releases');
  const currentDir = path.join(baseDir, 'current');
  const platformCurrentDir = path.join(currentDir, platformKey);
  const currentBinaryPath = path.join(platformCurrentDir, binaryName);
  const currentMetadataPath = path.join(platformCurrentDir, 'INSTALL.json');

  return {
    baseDir,
    releasesDir,
    currentDir,
    platformCurrentDir,
    currentBinaryPath,
    currentMetadataPath,
  };
};

export const readInstallMetadata = async (metadataPath: string): Promise<InstallMetadata | undefined> => {
  try {
    const raw = await fs.readFile(metadataPath, 'utf8');
    const parsed = JSON.parse(raw);
    return isInstallMetadata(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

export const writeInstallMetadata = async (metadataPath: string, data: InstallMetadata): Promise<void> => {
  await fs.mkdir(path.dirname(metadataPath), { recursive: true });
  await fs.writeFile(metadataPath, JSON.stringify(data, null, 2), 'utf8');
};

export const pathExists = async (p: string): Promise<boolean> => {
  try {
    const stats = await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
};
