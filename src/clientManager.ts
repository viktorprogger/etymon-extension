import * as vscode from 'vscode';
import * as cp from 'child_process';
import { LanguageClient, LanguageClientOptions, ServerOptions, StreamInfo } from 'vscode-languageclient/node';
import { ResolvedServer } from './server/types';
import { resolveServerBlocking, ResolveServerConfig } from './server/resolveServer';

const PROGRESS_UPDATE_DEBOUNCE_MS = 150;
const STATUS_BAR_HIDE_DELAY_MS = 300;
const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 1000;

/**
 * Multi-root workspace mode.
 * - 'perFolder': separate LSP process and index per workspace folder
 * - 'shared': single LSP process with combined index for all workspace folders
 */
export type MultiRootMode = 'perFolder' | 'shared';

type FolderClientState = {
  client: LanguageClient;
  serverProcess: cp.ChildProcess | undefined;
  resolvedServer: ResolvedServer;
  folder: vscode.WorkspaceFolder;
};

/**
 * Manages Language Server Protocol clients for Etymon PHP language server.
 * Supports both per-folder and shared multi-root workspace modes.
 */
export class ClientManager {
  private mode: MultiRootMode = 'perFolder';
  private clients: Map<string, FolderClientState> = new Map();
  private sharedClient: FolderClientState | undefined;
  private readonly outputChannel: vscode.OutputChannel;
  private readonly context: vscode.ExtensionContext;
  private readonly statusBar: vscode.StatusBarItem;
  private pendingStarts: Map<string, Promise<void>> = new Map();
  private phpCheckCache: Map<string, boolean> = new Map();

  /**
   * Creates a new ClientManager instance.
   * @param context - VS Code extension context
   * @param outputChannel - Output channel for logging
   * @param statusBar - Status bar item for progress display
   */
  constructor(context: vscode.ExtensionContext, outputChannel: vscode.OutputChannel, statusBar: vscode.StatusBarItem) {
    this.context = context;
    this.outputChannel = outputChannel;
    this.statusBar = statusBar;
  }

  /**
   * Sets the multi-root workspace mode.
   * @param mode - The mode to set ('perFolder' or 'shared')
   */
  setMode(mode: MultiRootMode): void {
    this.mode = mode;
  }

  /**
   * Gets the current multi-root workspace mode.
   * @returns The current mode
   */
  getMode(): MultiRootMode {
    return this.mode;
  }

  /**
   * Starts language server clients for all workspace folders.
   * @param folders - Array of workspace folders to start clients for
   */
  async startAll(folders: readonly vscode.WorkspaceFolder[]): Promise<void> {
    if (this.mode === 'shared') {
      await this.startShared(folders);
    } else {
      for (const folder of folders) {
        await this.startForFolder(folder);
      }
    }
  }

  /**
   * Starts a language server client for a specific workspace folder.
   * Prevents duplicate starts through atomic pending operation tracking.
   * @param folder - The workspace folder to start a client for
   */
  async startForFolder(folder: vscode.WorkspaceFolder): Promise<void> {
    const key = folder.uri.toString();

    // Fast path: check if client already exists
    if (this.clients.has(key)) {
      return;
    }

    // Atomic check and create pending operation
    let startPromise = this.pendingStarts.get(key);
    if (!startPromise) {
      // Create and store the startup promise atomically
      startPromise = this._doStartForFolder(folder, key);
      this.pendingStarts.set(key, startPromise);
    }

    try {
      await startPromise;
    } finally {
      // Clean up pending operation regardless of success/failure
      this.pendingStarts.delete(key);
    }
  }

  private async hasPhpFiles(folder: vscode.WorkspaceFolder): Promise<boolean> {
    const cacheKey = folder.uri.toString();
    
    if (this.phpCheckCache.has(cacheKey)) {
      return this.phpCheckCache.get(cacheKey)!;
    }
    
    // Fast path: check for composer.json
    try {
      const composerUri = vscode.Uri.joinPath(folder.uri, 'composer.json');
      await vscode.workspace.fs.stat(composerUri);
      this.phpCheckCache.set(cacheKey, true);
      return true;
    } catch {
      // composer.json not found, continue with PHP file search
    }
    
    const hasPhp = (await vscode.workspace.findFiles(
      new vscode.RelativePattern(folder, '**/*.php'), 
      '{**/vendor/**,**/.git/**}', 
      1
    )).length > 0;
    
    this.phpCheckCache.set(cacheKey, hasPhp);
    return hasPhp;
  }

  private async _doStartForFolder(folder: vscode.WorkspaceFolder, key: string): Promise<void> {
    // Check if client already exists
    if (this.clients.has(key)) {
      return;
    }

    if (!await this.hasPhpFiles(folder)) {
      this.outputChannel.appendLine(`Skipping folder ${folder.name}: no PHP files found`);
      return;
    }

    const cfg = vscode.workspace.getConfiguration('php-etymon', folder);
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

    const dbUri = vscode.Uri.joinPath(storageUri, folder.name, 'php-etymon.db');
    
    const clientOptions: LanguageClientOptions = {
      documentSelector: [{ scheme: 'file', language: 'php', pattern: `${folder.uri.fsPath}/**/*` }],
      workspaceFolder: folder,
      initializationOptions: {
        dbPath: dbUri.fsPath,
        disableExecuteCommandProvider: true,
      },
      outputChannel: this.outputChannel,
      traceOutputChannel: this.outputChannel,
    };

    // Create state first without client
    const state: FolderClientState = {
      client: null as any, // Will be set below
      serverProcess: undefined,
      resolvedServer: resolved,
      folder,
    };
    this.clients.set(key, state);

    // Now create client with proper server options
    state.client = new LanguageClient(`php-etymon-${folder.name}`, `PHP Etymon (${folder.name})`, this.createServerOptions(resolved, state), clientOptions);

    this.outputChannel.appendLine(`Starting PHP Etymon for folder: ${folder.name} (${folder.uri.fsPath})`);
    this.context.subscriptions.push(state.client);

    this.setupProgressHandling(state.client, folder.name);

    await state.client.start();
  }

  private async startShared(folders: readonly vscode.WorkspaceFolder[]): Promise<void> {
    if (this.sharedClient) {
      return;
    }

    const phpFolders = [];
    for (const folder of folders) {
      if (await this.hasPhpFiles(folder)) {
        phpFolders.push(folder);
      }
    }

    if (phpFolders.length === 0) {
      this.outputChannel.appendLine('No PHP folders found for shared mode');
      return;
    }

    const firstFolder = phpFolders[0];
    const cfg = vscode.workspace.getConfiguration('php-etymon', firstFolder);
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

    const dbUri = vscode.Uri.joinPath(storageUri, 'shared', 'php-etymon.db');
    const workspaceRoots = phpFolders.map((f) => f.uri.fsPath);

    const clientOptions: LanguageClientOptions = {
      documentSelector: [{ scheme: 'file', language: 'php' }],
      workspaceFolder: firstFolder,
      initializationOptions: {
        dbPath: dbUri.fsPath,
        workspaceRoots,
        disableExecuteCommandProvider: true,
      },
      outputChannel: this.outputChannel,
      traceOutputChannel: this.outputChannel,
    };

    // Create state first without client
    const state: FolderClientState = {
      client: null as any, // Will be set below
      serverProcess: undefined,
      resolvedServer: resolved,
      folder: firstFolder,
    };

    // Now create client with proper server options
    state.client = new LanguageClient('php-etymon-shared', 'PHP Etymon (Shared)', this.createServerOptions(resolved, state), clientOptions);

    this.outputChannel.appendLine(`Starting PHP Etymon in shared mode for ${phpFolders.length} folders`);
    this.context.subscriptions.push(state.client);

    this.setupProgressHandling(state.client, 'Shared');

    await state.client.start();

    this.sharedClient = state;
  }

  private createServerOptions(resolved: ResolvedServer, state: FolderClientState): ServerOptions {
    return async (): Promise<StreamInfo> => {
      const spawnOptions: cp.SpawnOptions = resolved.cwd 
        ? { cwd: resolved.cwd, stdio: ['pipe', 'pipe', 'pipe'] } 
        : { stdio: ['pipe', 'pipe', 'pipe'] };
      const proc = cp.spawn(resolved.command, resolved.args, spawnOptions);
      
      // Store the process reference for cleanup
      state.serverProcess = proc;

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
        // Clear the process reference when it exits
        if (state.serverProcess === proc) {
          state.serverProcess = undefined;
        }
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
    let progressTimeout: NodeJS.Timeout | undefined;

    const debouncedUpdate = (updateFn: () => void) => {
      if (progressTimeout) {
        clearTimeout(progressTimeout);
      }
      progressTimeout = setTimeout(updateFn, PROGRESS_UPDATE_DEBOUNCE_MS);
    };

    client.onNotification('$/progress', (params: any) => {
      try {
        const token = params?.token?.value ?? params?.token;
        if (token !== 'php-etymon-index') {
          return;
        }

        const value = params?.value;
        const kind = value?.kind;
        if (kind === 'begin') {
          progressTitle = String(value?.title ?? progressTitle);
          debouncedUpdate(() => {
            this.statusBar.text = `PHP Etymon (${folderName}): ${progressTitle} 0%`;
            this.statusBar.tooltip = String(value?.message ?? progressTitle);
            this.statusBar.show();
          });
          return;
        }
        if (kind === 'report') {
          const pct = typeof value?.percentage === 'number' ? value.percentage : undefined;
          const msg = typeof value?.message === 'string' ? value.message : 'Reindexing...';
          debouncedUpdate(() => {
            this.statusBar.text = pct !== undefined ? `PHP Etymon (${folderName}): ${progressTitle} ${pct}%` : `PHP Etymon (${folderName}): ${progressTitle}`;
            this.statusBar.tooltip = msg;
            this.statusBar.show();
          });
          return;
        }
        if (kind === 'end') {
          const msg = typeof value?.message === 'string' ? value.message : 'Completed';
          if (progressTimeout) {
            clearTimeout(progressTimeout);
            progressTimeout = undefined;
          }
          this.statusBar.text = `PHP Etymon (${folderName}): ${progressTitle} done`;
          this.statusBar.tooltip = msg;
          this.statusBar.show();
          setTimeout(() => this.statusBar.hide(), STATUS_BAR_HIDE_DELAY_MS);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.outputChannel.appendLine(`Failed to handle $/progress: ${message}`);
      }
    });
  }

  /**
   * Gets the language client for a specific document.
   * @param document - The document to get the client for
   * @returns The language client or undefined if not found
   */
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

  /**
   * Gets the language client for a specific workspace folder.
   * @param folder - The workspace folder to get the client for
   * @returns The language client or undefined if not found
   */
  getClientForFolder(folder: vscode.WorkspaceFolder): LanguageClient | undefined {
    if (this.mode === 'shared') {
      return this.sharedClient?.client;
    }

    const state = this.clients.get(folder.uri.toString());
    return state?.client;
  }

  /**
   * Gets all active language clients.
   * @returns Array of all active language clients
   */
  getAllClients(): LanguageClient[] {
    if (this.mode === 'shared') {
      return this.sharedClient ? [this.sharedClient.client] : [];
    }

    return Array.from(this.clients.values()).map((s) => s.client);
  }

  /**
   * Stops all language server clients and cleans up resources.
   */
  async stopAll(): Promise<void> {
    // Clear all pending operations
    this.pendingStarts.clear();
    this.phpCheckCache.clear();
    
    if (this.mode === 'shared') {
      if (this.sharedClient) {
        await this.stopClientState(this.sharedClient);
        this.sharedClient = undefined;
      }
    } else {
      for (const state of this.clients.values()) {
        await this.stopClientState(state);
      }
      this.clients.clear();
    }
  }

  /**
   * Stops the language server client for a specific workspace folder.
   * @param folder - The workspace folder to stop the client for
   */
  async stopForFolder(folder: vscode.WorkspaceFolder): Promise<void> {
    if (this.mode === 'shared') {
      return;
    }

    const key = folder.uri.toString();
    
    // Cancel any pending startup for this folder
    const pendingStart = this.pendingStarts.get(key);
    if (pendingStart) {
      this.pendingStarts.delete(key);
      // Note: We don't await the pending start since we're cancelling it
    }
    
    const state = this.clients.get(key);
    if (state) {
      await this.stopClientState(state);
      this.clients.delete(key);
    }
  }

  private async stopClientState(state: FolderClientState): Promise<void> {
    // Kill the server process if it exists
    if (state.serverProcess && !state.serverProcess.killed) {
      try {
        this.outputChannel.appendLine(`Killing server process (PID: ${state.serverProcess.pid})`);
        state.serverProcess.kill('SIGTERM');
        // Give it a moment to terminate gracefully
        await new Promise(resolve => setTimeout(resolve, GRACEFUL_SHUTDOWN_TIMEOUT_MS));
        // If still running, force kill
        if (!state.serverProcess.killed) {
          this.outputChannel.appendLine(`Force killing server process (PID: ${state.serverProcess.pid})`);
          state.serverProcess.kill('SIGKILL');
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.outputChannel.appendLine(`Failed to kill server process: ${message}`);
      }
    }
    
    // Stop the language client
    await state.client.stop();
  }

  /**
   * Restarts the language server client for a specific workspace folder.
   * @param folder - The workspace folder to restart the client for
   */
  async restartForFolder(folder: vscode.WorkspaceFolder): Promise<void> {
    await this.stopForFolder(folder);
    await this.startForFolder(folder);
  }

  /**
   * Restarts all language server clients.
   */
  async restartAll(): Promise<void> {
    try {
      await this.stopAll();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.outputChannel.appendLine(`Error during stopAll: ${message}`);
    }
    const folders = vscode.workspace.workspaceFolders;
    if (folders) {
      try {
        await this.startAll(folders);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.outputChannel.appendLine(`Error during startAll: ${message}`);
      }
    }
  }
}
