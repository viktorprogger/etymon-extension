import * as vscode from 'vscode';
import * as cp from 'child_process';
import { LanguageClient, LanguageClientOptions, ServerOptions, StreamInfo } from 'vscode-languageclient/node';
import * as fs from 'fs/promises';
import * as path from 'path';
import { ensureDownloadedBinary } from './server/downloadedBinary';
import { hardcodedDevRoot } from './server/platform';
import { getDownloadedServerStatus, maybeStartBackgroundUpdate, resolveServerBlocking, ResolveServerConfig } from './server/resolveServer';
import { ResolvedServer } from './server/types';

let client: LanguageClient | undefined;
let serverProcess: cp.ChildProcess | undefined;
let restartInProgress: Promise<void> | undefined;
let outputChannel: vscode.OutputChannel | undefined;

let lastResolvedServer: ResolvedServer | undefined;

const killServerProcess = async (ch: vscode.OutputChannel): Promise<void> => {
  const proc = serverProcess;
  serverProcess = undefined;
  if (!proc) {
    return;
  }

  const pid = proc.pid;
  if (!pid) {
    try {
      proc.kill('SIGTERM');
    } catch (error) {
      ch.appendLine(`Failed to kill server process: ${error}`);
    }
    return;
  }

  if (proc.killed) {
    return;
  }

  ch.appendLine(`Killing Etymon server process PID=${pid}...`);
  try {
    proc.kill('SIGTERM');
  } catch (error) {
    ch.appendLine(`Failed to SIGTERM server process PID=${pid}: ${error}`);
    return;
  }

  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => {
      try {
        if (!proc.killed) {
          ch.appendLine(`Server process PID=${pid} did not exit in time; sending SIGKILL...`);
          proc.kill('SIGKILL');
        }
      } catch (error) {
        ch.appendLine(`Failed to SIGKILL server process PID=${pid}: ${error}`);
      }
      resolve();
    }, 1500);

    proc.once('exit', () => {
      clearTimeout(timeout);
      resolve();
    });
  });
};

export async function activate(context: vscode.ExtensionContext) {
  const ch = vscode.window.createOutputChannel('Etymon Client');
  outputChannel = ch;
  context.subscriptions.push(ch);

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.name = 'Etymon';
  status.text = 'Etymon';
  status.tooltip = 'Etymon';
  status.command = 'etymon.reindexProject';
  status.hide();
  context.subscriptions.push(status);

  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    return;
  }

  let progressTitle = 'Indexing PHP project';

  const storageUri = context.globalStorageUri ?? context.storageUri;
  if (!storageUri) {
    ch.appendLine('Server not started: no storageUri/globalStorageUri available');
    return;
  }

  const startClient = async (): Promise<LanguageClient | undefined> => {
    if (client?.isRunning()) {
      return client;
    }

    const cfg = vscode.workspace.getConfiguration('etymon');
    const serverRoot = cfg.get<string>('serverRoot')?.trim() ?? '';
    const configuredServerPath = cfg.get<string>('serverPath')?.trim() ?? '';
    const autoUpdate = cfg.get<boolean>('server.autoUpdate') ?? true;
    const pinnedVersionRaw = cfg.get<string>('server.version')?.trim() ?? '';
    const repo = cfg.get<string>('server.githubRepo')?.trim() ?? '';
    const channel = (cfg.get<string>('server.channel')?.trim() || 'stable') as 'stable';

    const hasPhp = (await vscode.workspace.findFiles('**/*.php', '{**/vendor/**,**/.git/**}', 1)).length > 0;
    if (!hasPhp) {
      ch.appendLine('Server not started: workspace contains no PHP files');
      return undefined;
    }
    const dbUri = vscode.Uri.joinPath(storageUri, 'etymon.db');

    let serverOptions: ServerOptions | undefined;

    const spawnServer = (command: string, args: string[] = [], options?: cp.SpawnOptions): (() => Promise<StreamInfo>) => {
      return async () => {
        if (serverProcess && !serverProcess.killed) {
          try {
            serverProcess.kill('SIGTERM');
          } catch {
          }
        }

        const proc = cp.spawn(command, args, {
          ...options,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        serverProcess = proc;

        proc.on('error', (error) => {
          ch.appendLine(`Etymon server process error: ${error}`);
        });
        proc.stderr?.on('data', (chunk) => {
          try {
            ch.appendLine(String(chunk));
          } catch {
          }
        });
        proc.on('exit', (code, signal) => {
          ch.appendLine(`Etymon server exited: code=${code} signal=${signal}`);
          if (serverProcess === proc) {
            serverProcess = undefined;
          }
        });

        if (!proc.stdout || !proc.stdin) {
          throw new Error('Failed to start Etymon server: stdio not available');
        }

        return {
          reader: proc.stdout,
          writer: proc.stdin,
        };
      };
    };

    const resolverCfg: ResolveServerConfig = {
      serverRoot,
      serverPath: configuredServerPath,
      globalStorageFsPath: storageUri.fsPath,
      autoUpdate,
      pinnedVersion: pinnedVersionRaw,
      repo,
      channel,
    };

    const resolved = await resolveServerBlocking(resolverCfg, (msg) => ch.appendLine(msg));
    if (!resolved) {
      vscode.window.showErrorMessage('Etymon: failed to resolve server binary');
      return undefined;
    }
    lastResolvedServer = resolved;

    const spawnCwd = resolved.cwd ? { cwd: resolved.cwd } : undefined;
    serverOptions = spawnServer(resolved.command, resolved.args, spawnCwd);

    if (!serverOptions) {
      ch.appendLine('Server not started: serverOptions is not set');
      return undefined;
    }

    const clientOptions: LanguageClientOptions = {
      documentSelector: [{ scheme: 'file', language: 'php' }],
      workspaceFolder: folder,
      initializationOptions: {
        dbPath: dbUri.fsPath,
      },
      outputChannel: ch,
      traceOutputChannel: ch,
    };

    ch.appendLine(`Starting Etymon with workspace root: ${folder.uri.fsPath}`);
    client = new LanguageClient('etymon', 'Etymon', serverOptions, clientOptions);
    context.subscriptions.push(client);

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
          status.text = `Etymon: ${progressTitle} 0%`;
          status.tooltip = String(value?.message ?? progressTitle);
          status.show();
          return;
        }
        if (kind === 'report') {
          const pct = typeof value?.percentage === 'number' ? value.percentage : undefined;
          const msg = typeof value?.message === 'string' ? value.message : 'Reindexing...';
          status.text = pct !== undefined ? `Etymon: ${progressTitle} ${pct}%` : `Etymon: ${progressTitle}`;
          status.tooltip = msg;
          status.show();
          return;
        }
        if (kind === 'end') {
          const msg = typeof value?.message === 'string' ? value.message : 'Completed';
          status.text = `Etymon: ${progressTitle} done`;
          status.tooltip = msg;
          status.show();
          setTimeout(() => status.hide(), 300);
        }
      } catch (error) {
        ch.appendLine(`Failed to handle $/progress: ${error}`);
      }
    });

    client.start();

    setTimeout(() => {
      void maybeStartBackgroundUpdate(
        resolverCfg,
        (msg) => ch.appendLine(msg),
        (version) => {
          ch.appendLine(`Server updated to ${version ?? 'unknown version'}; restarting...`);
          void vscode.commands.executeCommand('etymon.restartServer');
        },
      );
    }, 0);

    return client;
  };

  const restartDisposable = vscode.commands.registerCommand('etymon.restartServer', async () => {
    if (restartInProgress) {
      await restartInProgress;
      return;
    }

    restartInProgress = (async () => {
      ch.appendLine('Restarting Etymon server...');
      try {
        if (client) {
          try {
            await client.stop();
          } catch (error) {
            ch.appendLine(`Failed to stop LanguageClient: ${error}`);
          }
        }

        await killServerProcess(ch);

        client = undefined;
        await startClient();
      } finally {
        restartInProgress = undefined;
      }
    })();

    await restartInProgress;
  });
  context.subscriptions.push(restartDisposable);

  const showReferencesDisposable = vscode.commands.registerCommand(
    'etymon.showReferences',
    (
      uriString: string,
      pos: { line: number; character: number },
      locations: { uri: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }[],
    ) => {
      const uri = vscode.Uri.parse(uriString);
      const position = new vscode.Position(pos.line, pos.character);
      const vsLocations = locations.map(
        (loc) =>
          new vscode.Location(
            vscode.Uri.parse(loc.uri),
            new vscode.Range(
              new vscode.Position(loc.range.start.line, loc.range.start.character),
              new vscode.Position(loc.range.end.line, loc.range.end.character),
            ),
          ),
      );

      return vscode.commands.executeCommand('editor.action.showReferences', uri, position, vsLocations);
    },
  );
  context.subscriptions.push(showReferencesDisposable);

  let reindexDisposable: vscode.Disposable | undefined;
  try {
    reindexDisposable = vscode.commands.registerCommand('etymon.reindexProject', async () => {
      const started = await startClient();
      if (!started?.isRunning()) {
        vscode.window.showErrorMessage('Etymon server is not running');
        return;
      }

      try {
        ch.appendLine('Executing reindex command...');
        await started.sendRequest('workspace/executeCommand', {
          command: 'etymon.internal.reindexProject',
        });
      } catch (error) {
        ch.appendLine(`Reindex command failed: ${error}`);
        vscode.window.showErrorMessage(`Failed to reindex project: ${error}`);
      }
    });
  } catch (error) {
    ch.appendLine(`Failed to register command etymon.reindexProject: ${error}`);
  }
  if (reindexDisposable) {
    context.subscriptions.push(reindexDisposable);
  }

  const moveClassDisposable = vscode.commands.registerCommand('etymon.moveClass', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return;
    }

    const started = await startClient();
    if (!started?.isRunning()) {
      vscode.window.showErrorMessage('Etymon server is not running');
      return;
    }

    const uri = editor.document.uri.toString();
    const pos = editor.selection.active;

    let info: any;
    try {
      info = await started.sendRequest('workspace/executeCommand', {
        command: 'etymon.internal.getMoveClassInfo',
        arguments: [uri, pos.line, pos.character],
      });
    } catch (error) {
      ch.appendLine(`getMoveClassInfo failed: ${error}`);
      vscode.window.showErrorMessage(`Etymon: Move Class failed: ${error}`);
      return;
    }

    if (!info?.currentNamespace || !info?.fullName) {
      vscode.window.showInformationMessage('Etymon: Move Class is not available for this symbol');
      return;
    }

    const newNamespace = await vscode.window.showInputBox({
      title: 'Move class to namespace',
      value: String(info.currentNamespace ?? ''),
      prompt: 'Enter new namespace',
    });
    if (newNamespace === undefined) {
      return;
    }

    const confirmed = await vscode.window.showInformationMessage(
      `Move ${info.fullName} to namespace ${newNamespace}?`,
      { modal: true },
      'Move',
    );
    if (confirmed !== 'Move') {
      return;
    }

    let result: any;
    try {
      result = await started.sendRequest('workspace/executeCommand', {
        command: 'etymon.internal.moveClass',
        arguments: [uri, pos.line, pos.character, newNamespace],
      });
    } catch (error) {
      vscode.window.showErrorMessage(`Etymon: Move Class failed: ${error}`);
      return;
    }

    const edit = result?.workspaceEdit;
    if (!edit) {
      vscode.window.showInformationMessage('Etymon: Nothing to change');
      return;
    }

    try {
      const vsEdit = await started.protocol2CodeConverter.asWorkspaceEdit(edit);
      if (!vsEdit) {
        vscode.window.showErrorMessage('Etymon: Failed to convert workspace edit');
        return;
      }
      const success = await vscode.workspace.applyEdit(vsEdit);
      if (!success) {
        vscode.window.showErrorMessage('Etymon: Failed to apply workspace edit');
      }
    } catch (error) {
      ch.appendLine(`applyEdit failed: ${error}`);
      vscode.window.showErrorMessage(`Etymon: Failed to apply edit: ${error}`);
    }
  });
  context.subscriptions.push(moveClassDisposable);

  const renameNamespaceDisposable = vscode.commands.registerCommand('etymon.renameNamespace', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return;
    }

    const started = await startClient();
    if (!started?.isRunning()) {
      vscode.window.showErrorMessage('Etymon server is not running');
      return;
    }

    const uri = editor.document.uri.toString();
    const pos = editor.selection.active;

    const docText = editor.document.getText();
    const m = docText.match(/^[\s\t]*namespace\s+([^;{]+)[;{]/m);
    const currentNamespace = m?.[1]?.trim() ?? '';
    if (!currentNamespace) {
      vscode.window.showInformationMessage('Etymon: Rename Namespace is not available for this file');
      return;
    }

    const newNamespace = await vscode.window.showInputBox({
      title: 'Rename namespace',
      value: String(currentNamespace),
      prompt: 'Enter new namespace',
    });
    if (newNamespace === undefined) {
      return;
    }

    const confirmed = await vscode.window.showInformationMessage(
      `Rename namespace ${currentNamespace} to ${newNamespace}?`,
      { modal: true },
      'Rename',
    );
    if (confirmed !== 'Rename') {
      return;
    }

    let result: any;
    try {
      result = await started.sendRequest('workspace/executeCommand', {
        command: 'etymon.internal.renameNamespace',
        arguments: [uri, pos.line, pos.character, newNamespace],
      });
    } catch (error) {
      ch.appendLine(`renameNamespace failed: ${error}`);
      vscode.window.showErrorMessage(`Etymon: Rename Namespace failed: ${error}`);
      return;
    }

    const edit = result?.workspaceEdit;
    if (!edit) {
      vscode.window.showInformationMessage('Etymon: Nothing to change');
      return;
    }

    try {
      const vsEdit = await started.protocol2CodeConverter.asWorkspaceEdit(edit);
      if (!vsEdit) {
        vscode.window.showErrorMessage('Etymon: Failed to convert workspace edit');
        return;
      }
      const success = await vscode.workspace.applyEdit(vsEdit);
      if (!success) {
        vscode.window.showErrorMessage('Etymon: Failed to apply workspace edit');
      }
    } catch (error) {
      ch.appendLine(`applyEdit failed: ${error}`);
      vscode.window.showErrorMessage(`Etymon: Failed to apply edit: ${error}`);
    }
  });
  context.subscriptions.push(renameNamespaceDisposable);

  const updateServerNowDisposable = vscode.commands.registerCommand('etymon.updateServerNow', async () => {
    const cfg = vscode.workspace.getConfiguration('etymon');
    const autoUpdate = cfg.get<boolean>('server.autoUpdate') ?? true;
    const pinnedVersionRaw = cfg.get<string>('server.version')?.trim() ?? '';
    const repo = cfg.get<string>('server.githubRepo')?.trim() ?? '';
    const channel = (cfg.get<string>('server.channel')?.trim() || 'stable') as 'stable';

    const before = await getDownloadedServerStatus(storageUri.fsPath);

    const ensured = await ensureDownloadedBinary(
      storageUri.fsPath,
      {
        autoUpdate,
        pinnedVersion: pinnedVersionRaw,
        repo,
        channel,
      },
      (msg) => ch.appendLine(msg),
      'blocking',
    );

    if (!ensured) {
      vscode.window.showErrorMessage('Etymon: server update failed');
      return;
    }

    const after = await getDownloadedServerStatus(storageUri.fsPath);
    if (before.version !== after.version) {
      await vscode.commands.executeCommand('etymon.restartServer');
      vscode.window.showInformationMessage(`Etymon: server updated to ${after.version ?? 'unknown'}`);
      return;
    }

    vscode.window.showInformationMessage('Etymon: server is already up to date');
  });
  context.subscriptions.push(updateServerNowDisposable);

  const showServerStatusDisposable = vscode.commands.registerCommand('etymon.showServerStatus', async () => {
    const statusLines: string[] = [];
    const current = await getDownloadedServerStatus(storageUri.fsPath);
    if (lastResolvedServer) {
      statusLines.push(`Active source: ${lastResolvedServer.source}`);
      if (lastResolvedServer.path) {
        statusLines.push(`Path: ${lastResolvedServer.path}`);
      }
      if (lastResolvedServer.cwd) {
        statusLines.push(`Cwd: ${lastResolvedServer.cwd}`);
      }
      if (lastResolvedServer.version) {
        statusLines.push(`Version: ${lastResolvedServer.version}`);
      }
    } else {
      statusLines.push('Active source: (not started yet)');
    }

    statusLines.push('');
    statusLines.push(`Downloaded current: ${current.binaryPath ?? '(none)'}`);
    statusLines.push(`Downloaded version: ${current.version ?? '(unknown)'}`);
    statusLines.push('');
    statusLines.push(`Dev override root: ${hardcodedDevRoot()}`);

    vscode.window.showInformationMessage(statusLines.join('\n'));
  });
  context.subscriptions.push(showServerStatusDisposable);

  await startClient();
}

export async function deactivate() {
  if (client) {
    await client.stop();
  }

  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel('Etymon Client');
  }
  await killServerProcess(outputChannel);
}
