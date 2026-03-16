import * as os from 'os';

export type PlatformInfo = {
  platformKey: string;
  osTitle: string;
  archTitle: string;
  archiveExt: 'tar.gz' | 'zip';
  binaryName: string;
};

export const getPlatformInfo = (): PlatformInfo => {
  const platform = process.platform;
  const arch = process.arch;

  const platformKey = `${platform}-${arch}`;

  const osTitleMap: Partial<Record<NodeJS.Platform, string>> = {
    darwin: 'Darwin',
    linux: 'Linux',
    win32: 'Windows',
  };

  const archToGo: Partial<Record<NodeJS.Architecture, 'amd64' | 'arm64' | '386'>> = {
    x64: 'amd64',
    arm64: 'arm64',
    ia32: '386',
  };

  const goArch = archToGo[arch];
  const archTitle = goArch === 'amd64' ? 'x86_64' : goArch === '386' ? 'i386' : goArch ?? arch;

  const osTitle = osTitleMap[platform] ?? 'Linux';
  const archiveExt: 'tar.gz' | 'zip' = platform === 'win32' ? 'zip' : 'tar.gz';
  const binaryName = platform === 'win32' ? 'php-etymon.exe' : 'php-etymon';

  return {
    platformKey,
    osTitle,
    archTitle,
    archiveExt,
    binaryName,
  };
};

export const hardcodedDevRoot = (): string => {
  return os.homedir() + '/projects/viktorprogger/php-etymon';
};

export const normalizeTagToVersion = (tag: string): string => {
  return tag.startsWith('v') ? tag.slice(1) : tag;
};
