import * as vscode from 'vscode';
import * as cp from 'child_process';
import { LanguageClient, LanguageClientOptions, ServerOptions, StreamInfo } from 'vscode-languageclient/node';
import * as path from 'path';
import { ResolvedServer } from './server/types';
import { resolveServerBlocking, ResolveServerConfig } from './server/resolveServer';

export type MultiRootMode = 'perFolder' | 'shared';

type FolderClientState = {
  client: LanguageClient;
  serverProcess: cp.ChildProcess | undefined;
  resolvedServer: ResolvedServer;
  folder: vscode.WorkspaceFolder;
};

export class ClientManager {
  private mode: MultiRootMode = 'perFolder';
  private clients: Map<string, FolderClientState> = new Map();
  private sharedClient: FolderClientState | undefined;
  private outputChannel: vscode.OutputChannel;
  private context: vscode.ExtensionContext;
  private statusBar: vscode.StatusBarItem;

  constructor(context: vscode.ExtensionContext, outputChannel: vscode.OutputChannel, statusBar: vscode.StatusBarItem) {
    this.context = context;
    this.outputChannel = outputChannel;
    this.statusBar = statusBar;
  }

  setMode(mode: MultiRootMode): void {
    this.mode = mode;
  }

  getMode(): MultiRootMode {
    return this.mode;
  }

  async startAll(folders: readonly vscode.WorkspaceFolder[]): Promise<void> {
    if (this.mode === 'shared') {
      await this.startShared(folders);
    } else {
      for (const folder of folders) {
        await this.startForFolder(folder);
      }
    }
  }

  async startForFolder(folder: vscode.WorkspaceFolder): Promise<void> {
    const key = folder.uri.toString();
    if (this.clients.has(key)) {
      return;
    }

    const hasPhp = (await vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/*.php'), '{**/vendor/**,**/.git/**}', 1)).length > 0;
    if (!hasPhp) {
      this.outputChannel.appendLine(`Skipping folder ${folder.name}: no PHP files found`);
      return;
    }

    const cfg = vscode.workspace.getConfiguration('etymon', folder);
    const storageUri = this.context.globalStorageUri ?? this.context.storageUri;
    if (!storageUri) {
      this.outputChannel.appendLine(`Cannot start client for ${folder.name}: no storage URI`);
      return;
    }

    const resolverCfg: ResolveServerConfig = {
      serverRoot: cfg.get<string>('serverRoot')?.trim() ?? '',
      serverPath: cfg.get<string>('serverPath')?.trim() ?? '',
      globalStorageFsPath: storageUri.fsPath,
      autoUpdate: cfg.get<boolean>('server.autoUpdate') ?? true,
      pinnedVersion: cfg.get<string>('server.version')?.trim() ?? '',
      repo: cfg.get<string>('server.githubRepo')?.trim() ?? '',
      channel: (cfg.get<string>('server.channel')?.trim() || 'stable') as 'stable',
    };

    const resolved = await resolveServerBlocking(resolverCfg, (msg) => this.outputChannel.appendLine(msg));
    if (!resolved) {
      this.outputChannel.appendLine(`Failed to resolve server for ${folder.name}`);
      return;
    }

    const dbUri = vscode.Uri.joinPath(storageUri, folder.name, 'etymon.db');
    const serverOptions = this.createServerOptions(resolved);
    const clientOptions: LanguageClientOptions = {
      documentSelector: [{ scheme: 'file', language: 'php', pattern: `${folder.uri.fsPath}/**/*` }],
      workspaceFolder: folder,
      initializationOptions: {
        dbPath: dbUri.fsPath,
      },
      outputChannel: this.outputChannel,
      traceOutputChannel: this.outputChannel,
    };

    this.outputChannel.appendLine(`Starting Etymon for folder: ${folder.name} (${folder.uri.fsPath})`);
    const client = new LanguageClient(`etymon-${folder.name}`, `Etymon (${folder.name})`, serverOptions, clientOptions);
    this.context.subscriptions.push(client);

    this.setupProgressHandling(client, folder.name);

    await client.start();

    const state: FolderClientState = {
      client,
      serverProcess: undefined,
      resolvedServer: resolved,
      folder,
    };
    this.clients.set(key, state);
  }

  private async startShared(folders: readonly vscode.WorkspaceFolder[]): Promise<void> {
    if (this.sharedClient) {
      return;
    }

    const phpFolders = [];
    for (const folder of folders) {
      const hasPhp = (await vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/*.php'), '{**/vendor/**,**/.git/**}', 1)).length > 0;
      if (hasPhp) {
        phpFolders.push(folder);
      }
    }

    if (phpFolders.length === 0) {
      this.outputChannel.appendLine('No PHP folders found for shared mode');
      return;
    }

    const firstFolder = phpFolders[0];
    const cfg = vscode.workspace.getConfiguration('etymon', firstFolder);
    const storageUri = this.context.globalStorageUri ?? this.context.storageUri;
    if (!storageUri) {
      this.outputChannel.appendLine('Cannot start shared client: no storage URI');
      return;
    }

    const resolverCfg: ResolveServerConfig = {
      serverRoot: cfg.get<string>('serverRoot')?.trim() ?? '',
      serverPath: cfg.get<string>('serverPath')?.trim() ?? '',
      globalStorageFsPath: storageUri.fsPath,
      autoUpdate: cfg.get<boolean>('server.autoUpdate') ?? true,
      pinnedVersion: cfg.get<string>('server.version')?.trim() ?? '',
      repo: cfg.get<string>('server.githubRepo')?.trim() ?? '',
      channel: (cfg.get<string>('server.channel')?.trim() || 'stable') as 'stable',
    };

    const resolved = await resolveServerBlocking(resolverCfg, (msg) => this.outputChannel.appendLine(msg));
    if (!resolved) {
      this.outputChannel.appendLine('Failed to resolve server for shared mode');
      return;
    }

    const dbUri = vscode.Uri.joinPath(storageUri, 'shared', 'etymon.db');
    const workspaceRoots = phpFolders.map((f) => f.uri.fsPath);

    const serverOptions = this.createServerOptions(resolved);
    const clientOptions: LanguageClientOptions = {
      documentSelector: [{ scheme: 'file', language: 'php' }],
      workspaceFolder: firstFolder,
      initializationOptions: {
        dbPath: dbUri.fsPath,
        workspaceRoots,
      },
      outputChannel: this.outputChannel,
      traceOutputChannel: this.outputChannel,
    };

    this.outputChannel.appendLine(`Starting Etymon in shared mode for ${phpFolders.length} folders`);
    const client = new LanguageClient('etymon-shared', 'Etymon (Shared)', serverOptions, clientOptions);
    this.context.subscriptions.push(client);

    this.setupProgressHandling(client, 'Shared');

    await client.start();

    this.sharedClient = {
      client,
      serverProcess: undefined,
      resolvedServer: resolved,
      folder: firstFolder,
    };
  }

  private createServerOptions(resolved: ResolvedServer): ServerOptions {
    return async (): Promise<StreamInfo> => {
      const spawnOptions: cp.SpawnOptions = resolved.cwd 
        ? { cwd: resolved.cwd, stdio: ['pipe', 'pipe', 'pipe'] } 
        : { stdio: ['pipe', 'pipe', 'pipe'] };
      const proc = cp.spawn(resolved.command, resolved.args, spawnOptions);

      proc.on('error', (error: Error) => {
        this.outputChannel.appendLine(`Server process error: ${error}`);
      });
      proc.stderr?.on('data', (chunk: Buffer) => {
        try {
          this.outputChannel.appendLine(String(chunk));
        } catch {}
      });
      proc.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
        this.outputChannel.appendLine(`Server exited: code=${code} signal=${signal}`);
      });

      if (!proc.stdout || !proc.stdin) {
        throw new Error('Failed to start server: stdio not available');
      }

      return {
        reader: proc.stdout,
        writer: proc.stdin,
      };
    };
  }

  private setupProgressHandling(client: LanguageClient, folderName: string): void {
    let progressTitle = 'Indexing PHP project';

    client.onNotification('$/progress', (params: any) => {
      try {
        const token = params?.token?.value ?? params?.token;
        if (token !== 'etymon-index') {
          return;
        }

        const value = params?.value;
        const kind = value?.kind;
        if (kind === 'begin') {
          progressTitle = String(value?.title ?? progressTitle);
          this.statusBar.text = `Etymon (${folderName}): ${progressTitle} 0%`;
          this.statusBar.tooltip = String(value?.message ?? progressTitle);
          this.statusBar.show();
          return;
        }
        if (kind === 'report') {
          const pct = typeof value?.percentage === 'number' ? value.percentage : undefined;
          const msg = typeof value?.message === 'string' ? value.message : 'Reindexing...';
          this.statusBar.text = pct !== undefined ? `Etymon (${folderName}): ${progressTitle} ${pct}%` : `Etymon (${folderName}): ${progressTitle}`;
          this.statusBar.tooltip = msg;
          this.statusBar.show();
          return;
        }
        if (kind === 'end') {
          const msg = typeof value?.message === 'string' ? value.message : 'Completed';
          this.statusBar.text = `Etymon (${folderName}): ${progressTitle} done`;
          this.statusBar.tooltip = msg;
          this.statusBar.show();
          setTimeout(() => this.statusBar.hide(), 300);
        }
      } catch (error) {
        this.outputChannel.appendLine(`Failed to handle $/progress: ${error}`);
      }
    });
  }

  getClientForDocument(document: vscode.TextDocument): LanguageClient | undefined {
    if (this.mode === 'shared') {
      return this.sharedClient?.client;
    }

    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!folder) {
      return undefined;
    }

    const state = this.clients.get(folder.uri.toString());
    return state?.client;
  }

  getClientForFolder(folder: vscode.WorkspaceFolder): LanguageClient | undefined {
    if (this.mode === 'shared') {
      return this.sharedClient?.client;
    }

    const state = this.clients.get(folder.uri.toString());
    return state?.client;
  }

  getAllClients(): LanguageClient[] {
    if (this.mode === 'shared') {
      return this.sharedClient ? [this.sharedClient.client] : [];
    }

    return Array.from(this.clients.values()).map((s) => s.client);
  }

  async stopAll(): Promise<void> {
    if (this.mode === 'shared') {
      if (this.sharedClient) {
        await this.sharedClient.client.stop();
        this.sharedClient = undefined;
      }
    } else {
      for (const state of this.clients.values()) {
        await state.client.stop();
      }
      this.clients.clear();
    }
  }

  async stopForFolder(folder: vscode.WorkspaceFolder): Promise<void> {
    if (this.mode === 'shared') {
      return;
    }

    const key = folder.uri.toString();
    const state = this.clients.get(key);
    if (state) {
      await state.client.stop();
      this.clients.delete(key);
    }
  }

  async restartForFolder(folder: vscode.WorkspaceFolder): Promise<void> {
    await this.stopForFolder(folder);
    await this.startForFolder(folder);
  }

  async restartAll(): Promise<void> {
    await this.stopAll();
    const folders = vscode.workspace.workspaceFolders;
    if (folders) {
      await this.startAll(folders);
    }
  }
}
