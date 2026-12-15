import * as vscode from 'vscode';
import * as cp from 'child_process';
import { LanguageClient, LanguageClientOptions, ServerOptions } from 'vscode-languageclient/node';
import { ResolveServerConfig, resolveServerBlocking } from './server/resolveServer';
import { ResolvedServer } from './server/types';

export type MultiRootMode = 'perFolder' | 'shared';

type ClientState = {
  client: LanguageClient;
  serverProcess: cp.ChildProcess | undefined;
  resolvedServer: ResolvedServer;
  folder: vscode.WorkspaceFolder;
};

const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 5000;

// The server emits VS Code's editor command with plain JSON arguments. VS Code only
// accepts native Uri/Position/Location instances, so route the command through the
// extension's own handler, which converts the arguments before calling the editor command.
const SHOW_REFERENCES_COMMAND = 'editor.action.showReferences';
const EXTENSION_SHOW_REFERENCES_COMMAND = 'php-etymon.showReferences';

function routeShowReferencesToExtension(lens: vscode.CodeLens): vscode.CodeLens {
  if (lens.command?.command !== SHOW_REFERENCES_COMMAND) {
    return lens;
  }
  return {
    ...lens,
    command: { ...lens.command, command: EXTENSION_SHOW_REFERENCES_COMMAND },
  };
}

/**
 * Singleton manager for the single PHP Etymon language server client.
 */
class PhpEtymonClient {
  private client: ClientState | undefined;
  private mode: MultiRootMode = 'perFolder';
  private pendingStart: Promise<void> | undefined;
  private phpCheckCache: Map<string, boolean> = new Map();
  
  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly outputChannel: vscode.OutputChannel,
    private readonly statusBar: vscode.StatusBarItem,
  ) {}

  static instance: PhpEtymonClient | undefined;

  static getInstance(
    context: vscode.ExtensionContext,
    outputChannel: vscode.OutputChannel,
    statusBar: vscode.StatusBarItem,
  ): PhpEtymonClient {
    if (!this.instance) {
      this.instance = new PhpEtymonClient(context, outputChannel, statusBar);
    }
    return this.instance;
  }

  setMode(mode: MultiRootMode): void {
    this.mode = mode;
  }

  getMode(): MultiRootMode {
    return this.mode;
  }

  getWorkspaceRoots(): string[] {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders) {
      return [];
    }
    return folders.map(f => f.uri.fsPath);
  }

  getClient(): LanguageClient | undefined {
    return this.client?.client;
  }

  getAllClients(): LanguageClient[] {
    return this.client ? [this.client.client] : [];
  }

  async start(folders: readonly vscode.WorkspaceFolder[]): Promise<void> {
    if (this.pendingStart) {
      return this.pendingStart;
    }

    this.pendingStart = this._doStart(folders);
    try {
      await this.pendingStart;
    } finally {
      this.pendingStart = undefined;
    }
  }

  private async _doStart(folders: readonly vscode.WorkspaceFolder[]): Promise<void> {
    if (this.client) {
      return;
    }

    const phpFolders = [];
    for (const folder of folders) {
      if (await this.hasPhpFiles(folder)) {
        phpFolders.push(folder);
      }
    }

    if (phpFolders.length === 0) {
      this.outputChannel.appendLine('No PHP folders found for PHP Etymon');
      return;
    }

    const firstFolder = phpFolders[0];
    const cfg = vscode.workspace.getConfiguration('php-etymon', firstFolder);
    const storageUri = this.context.globalStorageUri ?? this.context.storageUri;
    if (!storageUri) {
      this.outputChannel.appendLine('Cannot start PHP Etymon: no storage URI');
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
      this.outputChannel.appendLine('Failed to resolve PHP Etymon server');
      return;
    }

    const dbUri = vscode.Uri.joinPath(storageUri, 'shared', 'php-etymon.db');

    const clientOptions: LanguageClientOptions = {
      documentSelector: phpFolders.map((f) => ({ scheme: 'file', language: 'php', pattern: `${f.uri.fsPath}/**/*.php` })),
      initializationOptions: {
        dbPath: dbUri.fsPath,
        multiRootMode: this.mode,
        disableExecuteCommandProvider: true,
      },
      outputChannel: this.outputChannel,
      traceOutputChannel: this.outputChannel,
      middleware: {
        provideCodeLenses: (document, token, next) =>
          Promise.resolve(next(document, token)).then((lenses) =>
            lenses ? lenses.map(routeShowReferencesToExtension) : lenses,
          ),
        resolveCodeLens: (lens, token, next) =>
          Promise.resolve(next(lens, token)).then((resolved) =>
            resolved ? routeShowReferencesToExtension(resolved) : resolved,
          ),
      },
    };

    // Create state first without client
    const state: ClientState = {
      client: null as any, // Will be set below
      serverProcess: undefined,
      resolvedServer: resolved,
      folder: firstFolder,
    };

    // Now create client with proper server options
    const clientName = this.mode === 'shared' ? 'php-etymon-shared' : 'php-etymon-perfolder';
    const clientDisplayName = `PHP Etymon (${this.mode})`;
    state.client = new LanguageClient(clientName, clientDisplayName, this.createServerOptions(resolved, state), clientOptions);

    this.outputChannel.appendLine(`Starting PHP Etymon in ${this.mode} mode for ${phpFolders.length} folders`);

    this.setupProgressHandling(state.client);

    await state.client.start();

    this.client = state;
  }

  private createServerOptions(resolved: ResolvedServer, state: ClientState): ServerOptions {
    return async (): Promise<any> => {
      const cfg = vscode.workspace.getConfiguration('php-etymon');
      const verbose = cfg.get<string>('verbosity') === 'verbose';
      const env = verbose
        ? { ...process.env, PHP_LSP_LOG_LEVEL: 'debug' }
        : process.env;
      const spawnOptions: cp.SpawnOptions = resolved.cwd
        ? { cwd: resolved.cwd, stdio: ['pipe', 'pipe', 'pipe'], env }
        : { stdio: ['pipe', 'pipe', 'pipe'], env };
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

  private setupProgressHandling(client: LanguageClient): void {
    const progressTitle = 'Indexing PHP project';
    // State machine: idle → waiting (show pending) → showing → finishing (hide pending) → idle
    let state: 'idle' | 'waiting' | 'showing' | 'finishing' = 'idle';
    let showTimer: NodeJS.Timeout | undefined;
    let hideTimer: NodeJS.Timeout | undefined;
    let updateTimer: NodeJS.Timeout | undefined;
    let lastPercentage = 0;
    let lastMessage = '';

    const clearTimers = () => {
      if (showTimer) { clearTimeout(showTimer); showTimer = undefined; }
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = undefined; }
      if (updateTimer) { clearTimeout(updateTimer); updateTimer = undefined; }
    };

    const goIdle = () => {
      clearTimers();
      this.statusBar.hide();
      state = 'idle';
    };

    const applyUpdate = () => {
      if (updateTimer) { clearTimeout(updateTimer); updateTimer = undefined; }
      this.statusBar.text = `$(loading~spin) ${progressTitle}: ${lastPercentage}%`;
      this.statusBar.tooltip = `${progressTitle}: ${lastPercentage}%${lastMessage ? ` - ${lastMessage}` : ''}`;
    };

    const scheduleUpdate = () => {
      if (updateTimer) { clearTimeout(updateTimer); }
      updateTimer = setTimeout(() => {
        updateTimer = undefined;
        this.statusBar.text = `$(loading~spin) ${progressTitle}: ${lastPercentage}%`;
        this.statusBar.tooltip = `${progressTitle}: ${lastPercentage}%${lastMessage ? ` - ${lastMessage}` : ''}`;
      }, 200);
    };

    const onEnd = () => {
      if (state === 'waiting') {
        // Indexing finished before the 500ms threshold — never show
        goIdle();
      } else if (state === 'showing') {
        applyUpdate();
        this.statusBar.text = `$(check) ${progressTitle}: 100%`;
        state = 'finishing';
        hideTimer = setTimeout(goIdle, 3000);
      }
      // idle / finishing: no-op
    };

    client.onNotification('$/progress', (params: any) => {
      const token = params?.token?.value ?? params?.token;
      if (token !== 'php-etymon-index' && token !== 'php-etymon-reindex') { return; }

      const value = params?.value;
      const kind = value?.kind;

      if (kind === 'begin') {
        if (state === 'idle') {
          state = 'waiting';
          showTimer = setTimeout(() => {
            showTimer = undefined;
            state = 'showing';
            applyUpdate();
            this.statusBar.show();
          }, 500);
        }
        return;
      }

      if (kind === 'report') {
        lastPercentage = typeof value.percentage === 'number' ? value.percentage : lastPercentage;
        lastMessage = typeof value.message === 'string' ? value.message : lastMessage;

        if (lastPercentage >= 100) {
          onEnd();
          return;
        }

        if (state === 'waiting') {
          // cache only, visual update deferred until show
        } else if (state === 'showing') {
          scheduleUpdate();
        } else if (state === 'finishing') {
          // New progress during the post-completion hide window
          clearTimers();
          state = 'showing';
          applyUpdate();
          this.statusBar.show();
        }
        return;
      }

      if (kind === 'end') {
        onEnd();
      }
    });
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
      // composer.json doesn't exist, check for PHP files
    }

    const hasPhp = (await vscode.workspace.findFiles(
      new vscode.RelativePattern(folder, '**/*.php'), 
      '{**/vendor/**,**/.git/**}', 
      1
    )).length > 0;
    
    this.phpCheckCache.set(cacheKey, hasPhp);
    return hasPhp;
  }

  async stop(): Promise<void> {
    // Clear all pending operations
    this.phpCheckCache.clear();
    
    if (this.client) {
      await this.stopClientState(this.client);
      this.client = undefined;
    }
  }

  private async stopClientState(state: ClientState): Promise<void> {
    // Send proper LSP shutdown first so the server can flush and exit cleanly.
    // Pass a timeout so we don't wait forever if the server is unresponsive.
    try {
      await state.client.stop(GRACEFUL_SHUTDOWN_TIMEOUT_MS);
    } catch {
      // Ignore — we'll force-kill below if the process is still alive.
    }

    try {
      state.client.dispose();
    } catch {
      // Ignore disposal errors.
    }

    // Force-kill only if the process is still running after the graceful stop.
    if (state.serverProcess && state.serverProcess.exitCode === null) {
      try {
        this.outputChannel.appendLine(`Force killing server process (PID: ${state.serverProcess.pid})`);
        state.serverProcess.kill('SIGKILL');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.outputChannel.appendLine(`Failed to kill server process: ${message}`);
      }
    }
  }

  async restart(): Promise<void> {
    try {
      await this.stop();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.outputChannel.appendLine(`Error during stop: ${message}`);
    }
    const folders = vscode.workspace.workspaceFolders;
    if (folders) {
      try {
        await this.start(folders);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.outputChannel.appendLine(`Error during start: ${message}`);
      }
    }
  }
}

export { PhpEtymonClient };
