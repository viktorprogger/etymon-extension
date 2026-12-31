import * as vscode from 'vscode';
import { PhpEtymonClient, MultiRootMode } from './phpEtymonClient';
import { ensureDownloadedBinary } from './server/downloadedBinary';
import { hardcodedDevRoot } from './server/platform';
import { getDownloadedServerStatus } from './server/resolveServer';

interface MoveClassInfo {
  currentNamespace?: string;
  fullName?: string;
}

interface MoveClassResult {
  workspaceEdit?: import('vscode-languageclient').WorkspaceEdit;
}

interface RenameNamespaceResult {
  workspaceEdit?: import('vscode-languageclient').WorkspaceEdit;
}

let client: PhpEtymonClient | undefined;
let outputChannel: vscode.OutputChannel | undefined;
let statusBar: vscode.StatusBarItem | undefined;

console.log('[PHP Etymon] Module variables initialized, about to export activate/deactivate');

/**
 * Parameters for executing a refactoring command.
 */
interface RefactoringCommandParams {
  command: string;
  getInfo?: (client: import('vscode-languageclient/node').LanguageClient, uri: string, pos: vscode.Position) => Promise<any>;
  validateInfo?: (info: any) => boolean;
  getInputBoxOptions: (info: any) => { title: string; value: string; prompt: string };
  getConfirmationMessage: (info: any, newValue: string) => string;
  confirmButtonText: string;
  getCommandArgs: (uri: string, pos: vscode.Position, newValue: string) => any[];
  errorPrefix: string;
}

function isVerbose(): boolean {
  const cfg = vscode.workspace.getConfiguration('php-etymon');
  return cfg.get<string>('verbosity') === 'verbose';
}

/**
 * Logs debug performance metrics for an operation (only in verbose mode).
 */
function logVerboseMetrics(
  operation: string,
  clientRoundtripMs: number,
  editApplyMs: number,
  serverMetrics?: any,
) {
  if (!outputChannel || !isVerbose()) return;

  const parts: string[] = [];
  if (serverMetrics?.durationMs !== undefined) {
    parts.push(`server: ${serverMetrics.durationMs}ms`);
  }
  if (serverMetrics?.memoryUsedBytes !== undefined && serverMetrics.memoryUsedBytes > 0) {
    parts.push(`memory: ${Math.round(serverMetrics.memoryUsedBytes / 1024)}KB`);
  }
  if (serverMetrics?.refCount !== undefined) {
    parts.push(`${serverMetrics.refCount} refs`);
  }
  if (serverMetrics?.fileCount !== undefined) {
    parts.push(`${serverMetrics.fileCount} files`);
  }
  if (serverMetrics?.editCount !== undefined) {
    parts.push(`${serverMetrics.editCount} edits`);
  }
  parts.push(`roundtrip: ${clientRoundtripMs}ms`);
  parts.push(`apply: ${editApplyMs}ms`);

  outputChannel.appendLine(`[debug] ${operation}: ${parts.join(' | ')}`);
}

/**
 * Executes a refactoring command with common workflow:
 * 1. Get info from server (optional)
 * 2. Validate info (optional)
 * 3. Show input box for new value
 * 4. Show confirmation dialog
 * 5. Execute command and apply workspace edit
 * @param params - Refactoring command parameters
 */
async function executeRefactoringCommand(params: RefactoringCommandParams): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !client || !outputChannel) {
    return;
  }

  const lsClient = client.getClient();
  if (!lsClient?.isRunning()) {
    vscode.window.showErrorMessage('PHP Etymon server is not running');
    return;
  }

  const uri = editor.document.uri.toString();
  const pos = editor.selection.active;

  let info: any;
  if (params.getInfo) {
    try {
      info = await lsClient.sendRequest('workspace/executeCommand', {
        command: params.command,
        arguments: [uri, pos.line, pos.character],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outputChannel.appendLine(`${params.command} failed: ${message}`);
      vscode.window.showErrorMessage(`${params.errorPrefix} failed: ${message}`);
      return;
    }

    if (params.validateInfo && !params.validateInfo(info)) {
      vscode.window.showInformationMessage(`${params.errorPrefix} is not available for this symbol`);
      return;
    }
  }

  const inputOptions = params.getInputBoxOptions(info);
  const newValue = await vscode.window.showInputBox(inputOptions);
  if (newValue === undefined) {
    return;
  }

  const confirmed = await vscode.window.showInformationMessage(
    params.getConfirmationMessage(info, newValue),
    { modal: true },
    params.confirmButtonText,
  );
  if (confirmed === undefined || confirmed !== params.confirmButtonText) {
    return;
  }

  let result: { workspaceEdit?: import('vscode-languageclient').WorkspaceEdit };
  const operationStartTime = Date.now();
  
  try {
    result = await lsClient.sendRequest('workspace/executeCommand', {
      command: params.command,
      arguments: params.getCommandArgs(uri, pos, newValue),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    outputChannel.appendLine(`${params.errorPrefix} failed: ${message}`);
    vscode.window.showErrorMessage(`${params.errorPrefix} failed: ${message}`);
    return;
  }

  const operationDuration = Date.now() - operationStartTime;

  const edit = result?.workspaceEdit;
  if (!edit) {
    vscode.window.showInformationMessage('PHP Etymon: Nothing to change');
    return;
  }

  let editDuration = 0;
  try {
    const vsEdit = await lsClient.protocol2CodeConverter.asWorkspaceEdit(edit);
    if (!vsEdit) {
      vscode.window.showErrorMessage('PHP Etymon: Failed to convert workspace edit');
      return;
    }

    const editStartTime = Date.now();
    const success = await vscode.workspace.applyEdit(vsEdit);
    editDuration = Date.now() - editStartTime;

    if (!success) {
      vscode.window.showErrorMessage('PHP Etymon: Failed to apply workspace edit');
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    outputChannel.appendLine(`applyEdit failed: ${message}`);
    vscode.window.showErrorMessage(`PHP Etymon: Failed to apply edit: ${message}`);
    return;
  }

  const serverMetrics =
    result && typeof result === 'object' && 'metrics' in result
      ? (result as any).metrics
      : undefined;
  logVerboseMetrics(params.errorPrefix, operationDuration, editDuration, serverMetrics);
}

/**
 * Activates the PHP Etymon extension.
 * @param context - VS Code extension context
 */
export async function activate(context: vscode.ExtensionContext) {
  const ch = vscode.window.createOutputChannel('PHP Etymon');
  outputChannel = ch;
  context.subscriptions.push(ch);
  ch.appendLine('[PHP Etymon] Extension activated successfully');

  const getStorageUri = (): vscode.Uri | undefined => context.globalStorageUri ?? context.storageUri;

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar = status;
  status.name = 'PHP Etymon';
  status.text = 'PHP Etymon';
  status.tooltip = 'PHP Etymon';
  status.command = 'php-etymon.reindexProject';
  status.hide();
  context.subscriptions.push(status);

  client = PhpEtymonClient.getInstance(context, ch, status);

  const cfg = vscode.workspace.getConfiguration('php-etymon');
  const modeRaw = cfg.get<string>('multiRootMode')?.trim() || 'perFolder';
  const mode: MultiRootMode = ['perFolder', 'shared'].includes(modeRaw) 
    ? modeRaw as MultiRootMode 
    : 'perFolder';
  client.setMode(mode);

  const restartDisposable = vscode.commands.registerCommand('php-etymon.restartServer', async () => {
    if (!client) {
      return;
    }
    ch.appendLine('Restarting PHP Etymon server...');
    await client.restart();
  });
  context.subscriptions.push(restartDisposable);

  const showReferencesDisposable = vscode.commands.registerCommand(
    'php-etymon.showReferences',
    (
      uriString: string,
      pos: { line: number; character: number },
      locations?:
        | {
            uri: string;
            range: {
              start: { line: number; character: number };
              end: { line: number; character: number };
            };
          }[]
        | null,
    ) => {
      if (!locations || locations.length === 0) {
        return;
      }
      const uri = vscode.Uri.parse(uriString);
      const position = new vscode.Position(pos.line, pos.character);
      const vsLocations = locations.map(
        (loc) => new vscode.Location(
          vscode.Uri.parse(loc.uri),
          new vscode.Range(
            new vscode.Position(loc.range.start.line, loc.range.start.character),
            new vscode.Position(loc.range.end.line, loc.range.end.character),
          ),
        ),
      );
      if (vsLocations.length === 1) {
        return vscode.window.showTextDocument(vsLocations[0].uri, { selection: vsLocations[0].range });
      }
      return vscode.commands.executeCommand('editor.action.showReferences', uri, position, vsLocations);
    },
  );
  context.subscriptions.push(showReferencesDisposable);

  const reindexDisposable = vscode.commands.registerCommand('php-etymon.reindexProject', async () => {
    if (!client) {
      return;
    }

    const lsClient = client.getAllClients()[0];
    if (!lsClient?.isRunning()) {
      vscode.window.showErrorMessage('PHP Etymon server is not running');
      return;
    }

    const roots = client.getWorkspaceRoots();
    if (roots.length === 0) {
      vscode.window.showErrorMessage('No workspace roots found');
      return;
    }

    let targetRoot: string | undefined;

    if (roots.length > 1) {
      const items: vscode.QuickPickItem[] = [
        { label: 'All roots', description: 'Reindex all workspace roots' },
        ...roots.map((root: string) => ({ label: root, description: 'Reindex this root only' }))
      ];

      const selected = await vscode.window.showQuickPick(items, {
        placeHolder: 'Select workspace root to reindex'
      });

      if (!selected) {
        return;
      }

      if (selected.label !== 'All roots') {
        targetRoot = selected.label;
      }
    }

    try {
      if (targetRoot) {
        ch.appendLine(`Executing reindex command for ${targetRoot}...`);
        await lsClient.sendRequest('workspace/executeCommand', {
          command: 'php-etymon.internal.reindexProject',
          arguments: [{ root: targetRoot }]
        });
      } else {
        ch.appendLine('Executing reindex command for all roots...');
        await lsClient.sendRequest('workspace/executeCommand', {
          command: 'php-etymon.internal.reindexProject',
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ch.appendLine(`Reindex command failed: ${message}`);
      vscode.window.showErrorMessage(`Failed to reindex project: ${message}`);
    }
  });
  context.subscriptions.push(reindexDisposable);

  const moveClassDisposable = vscode.commands.registerCommand('php-etymon.moveClass', async () => {
    await executeRefactoringCommand({
      command: 'php-etymon.internal.moveClass',
      getInfo: async (client, uri, pos) => {
        return await client.sendRequest('workspace/executeCommand', {
          command: 'php-etymon.internal.getMoveClassInfo',
          arguments: [uri, pos.line, pos.character],
        });
      },
      validateInfo: (info: MoveClassInfo) => !!(info?.currentNamespace && info?.fullName),
      getInputBoxOptions: (info: MoveClassInfo) => ({
        title: 'Move class to namespace',
        value: String(info?.currentNamespace ?? ''),
        prompt: 'Enter new namespace',
      }),
      getConfirmationMessage: (info: MoveClassInfo, newNamespace: string) => 
        `Move ${info.fullName} to namespace ${newNamespace}?`,
      confirmButtonText: 'Move',
      getCommandArgs: (uri, pos, newNamespace) => [uri, pos.line, pos.character, newNamespace],
      errorPrefix: 'PHP Etymon: Move Class',
    });
  });
  context.subscriptions.push(moveClassDisposable);

  const renameNamespaceDisposable = vscode.commands.registerCommand('php-etymon.renameNamespace', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return;
    }

    const docText = editor.document.getText();
    const m = docText.match(/^[\s\t]*namespace\s+([^;{]+)[;{]/m);
    const currentNamespace = m?.[1]?.trim() ?? '';
    if (!currentNamespace) {
      vscode.window.showInformationMessage('PHP Etymon: Rename Namespace is not available for this file');
      return;
    }

    await executeRefactoringCommand({
      command: 'php-etymon.internal.renameNamespace',
      getInputBoxOptions: () => ({
        title: 'Rename namespace',
        value: currentNamespace,
        prompt: 'Enter new namespace',
      }),
      getConfirmationMessage: (_, newNamespace: string) => 
        `Rename namespace ${currentNamespace} to ${newNamespace}?`,
      confirmButtonText: 'Rename',
      getCommandArgs: (uri, pos, newNamespace) => [uri, pos.line, pos.character, newNamespace],
      errorPrefix: 'PHP Etymon: Rename Namespace',
    });
  });
  context.subscriptions.push(renameNamespaceDisposable);

  const updateServerNowDisposable = vscode.commands.registerCommand('php-etymon.updateServerNow', async () => {
    const storageUri = getStorageUri();
    if (!storageUri) {
      vscode.window.showErrorMessage('PHP Etymon: cannot update server (no storage URI available)');
      return;
    }

    const cfg = vscode.workspace.getConfiguration('php-etymon');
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
      vscode.window.showErrorMessage('PHP Etymon: server update failed');
      return;
    }

    const after = await getDownloadedServerStatus(storageUri.fsPath);
    if (before.version !== after.version) {
      await vscode.commands.executeCommand('php-etymon.restartServer');
      vscode.window.showInformationMessage(`PHP Etymon: server updated to ${after.version ?? 'unknown'}`);
      return;
    }

    vscode.window.showInformationMessage('PHP Etymon: server is already up to date');
  });
  context.subscriptions.push(updateServerNowDisposable);

  const showServerStatusDisposable = vscode.commands.registerCommand('php-etymon.showServerStatus', async () => {
    const statusLines: string[] = [];

    const storageUri = getStorageUri();
    const current = storageUri ? await getDownloadedServerStatus(storageUri.fsPath) : { binaryPath: undefined, version: undefined };
    
    if (client) {
      statusLines.push(`Mode: ${client.getMode()}`);
      statusLines.push(`Active clients: ${client.getAllClients().length}`);
    }

    statusLines.push('');
    statusLines.push(`Downloaded current: ${current.binaryPath ?? '(none)'}`);
    statusLines.push(`Downloaded version: ${current.version ?? '(unknown)'}`);
    statusLines.push('');
    statusLines.push(`Dev override root: ${hardcodedDevRoot()}`);

    vscode.window.showInformationMessage(statusLines.join('\n'));
  });
  context.subscriptions.push(showServerStatusDisposable);

  vscode.workspace.onDidChangeWorkspaceFolders(async () => {
    if (!client) {
      return;
    }
    try {
      // Restart all clients when workspace folders change
      await client.restart();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ch.appendLine(`Workspace folders change handling failed: ${message}`);
    }
  });

  vscode.workspace.onDidChangeConfiguration(async (event) => {
    if (!client || !event.affectsConfiguration('php-etymon.multiRootMode')) {
      return;
    }
    
    const cfg = vscode.workspace.getConfiguration('php-etymon');
    const newModeRaw = cfg.get<string>('multiRootMode')?.trim() || 'perFolder';
    const newMode: MultiRootMode = ['perFolder', 'shared'].includes(newModeRaw) 
      ? newModeRaw as MultiRootMode 
      : 'perFolder';
    const currentMode = client.getMode();
    
    if (newMode !== currentMode) {
      ch.appendLine(`Multi-root mode changed from ${currentMode} to ${newMode}, restarting clients...`);
      client.setMode(newMode);
      await client.restart();
    }
  });

  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    ch.appendLine('No workspace folders found');
    return;
  }

  client.start(folders).catch((error) => {
    ch.appendLine(`Failed to start PHP Etymon client(s): ${error}`);
  });
}

/**
 * Deactivates the PHP Etymon extension and stops all language server clients.
 */
export async function deactivate() {
  if (client) {
    await client.stop();
  }
}
