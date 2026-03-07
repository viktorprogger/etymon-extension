export type ServerSource = 'dev-go-run' | 'configured-path' | 'downloaded';

export type ResolvedServer = {
  source: ServerSource;
  command: string;
  args: string[];
  cwd?: string;
  version?: string;
  path?: string;
};

export type GitHubReleaseAsset = {
  name: string;
  browser_download_url: string;
};

export type GitHubRelease = {
  tag_name: string;
  assets: GitHubReleaseAsset[];
};

export type InstallMetadata = {
  version: string;
  platformKey: string;
  checksum: string;
  installedAt: string;
  archiveName: string;
  repo: string;
  tag: string;
};
