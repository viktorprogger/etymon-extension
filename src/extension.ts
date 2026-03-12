console.log('[Etymon] Module loaded - extension.ts/extension.js is being executed');

import * as vscode from 'vscode';
import { ClientManager, MultiRootMode } from './clientManager';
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

let manager: ClientManager | undefined;
let outputChannel: vscode.OutputChannel | undefined;
let statusBar: vscode.StatusBarItem | undefined;

console.log('[Etymon] Module variables initialized, about to export activate/deactivate');


export async function activate(context: vscode.ExtensionContext) {
  console.log('[Etymon] Extension activate() called');
  const ch = vscode.window.createOutputChannel('Etymon');
  outputChannel = ch;
  context.subscriptions.push(ch);
  ch.appendLine('[Etymon] Extension activated successfully');
  ch.show();

  const getStorageUri = (): vscode.Uri | undefined => context.globalStorageUri ?? context.storageUri;

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar = status;
  status.name = 'Etymon';
  status.text = 'Etymon';
  status.tooltip = 'Etymon';
  status.command = 'etymon.reindexProject';
  status.hide();
  context.subscriptions.push(status);

  manager = new ClientManager(context, ch, status);

  const cfg = vscode.workspace.getConfiguration('etymon');
  const modeRaw = cfg.get<string>('multiRootMode')?.trim() || 'perFolder';
  const mode: MultiRootMode = ['perFolder', 'shared'].includes(modeRaw) 
    ? modeRaw as MultiRootMode 
    : 'perFolder';
  manager.setMode(mode);

  const restartDisposable = vscode.commands.registerCommand('etymon.restartServer', async () => {
    if (!manager) {
      return;
    }
    ch.appendLine('Restarting Etymon server(s)...');
    await manager.restartAll();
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

  const reindexDisposable = vscode.commands.registerCommand('etymon.reindexProject', async () => {
    if (!manager) {
      return;
    }

    const editor = vscode.window.activeTextEditor;
    const client = editor ? manager.getClientForDocument(editor.document) : manager.getAllClients()[0];

    if (!client?.isRunning()) {
      vscode.window.showErrorMessage('Etymon server is not running');
      return;
    }

    try {
      ch.appendLine('Executing reindex command...');
      await client.sendRequest('workspace/executeCommand', {
        command: 'etymon.internal.reindexProject',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ch.appendLine(`Reindex command failed: ${message}`);
      vscode.window.showErrorMessage(`Failed to reindex project: ${message}`);
    }
  });
  context.subscriptions.push(reindexDisposable);

  const moveClassDisposable = vscode.commands.registerCommand('etymon.moveClass', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !manager) {
      return;
    }

    const client = manager.getClientForDocument(editor.document);
    if (!client?.isRunning()) {
      vscode.window.showErrorMessage('Etymon server is not running');
      return;
    }

    const uri = editor.document.uri.toString();
    const pos = editor.selection.active;

    let info: MoveClassInfo;
    try {
      info = await client.sendRequest('workspace/executeCommand', {
        command: 'etymon.internal.getMoveClassInfo',
        arguments: [uri, pos.line, pos.character],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ch.appendLine(`getMoveClassInfo failed: ${message}`);
      vscode.window.showErrorMessage(`Etymon: Move Class failed: ${message}`);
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
    if (confirmed === undefined || confirmed !== 'Move') {
      return;
    }

    let result: MoveClassResult;
    try {
      result = await client.sendRequest('workspace/executeCommand', {
        command: 'etymon.internal.moveClass',
        arguments: [uri, pos.line, pos.character, newNamespace],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      vscode.window.showErrorMessage(`Etymon: Move Class failed: ${message}`);
      return;
    }

    const edit = result?.workspaceEdit;
    if (!edit) {
      vscode.window.showInformationMessage('Etymon: Nothing to change');
      return;
    }

    try {
      const vsEdit = await client.protocol2CodeConverter.asWorkspaceEdit(edit);
      if (!vsEdit) {
        vscode.window.showErrorMessage('Etymon: Failed to convert workspace edit');
        return;
      }
      const success = await vscode.workspace.applyEdit(vsEdit);
      if (!success) {
        vscode.window.showErrorMessage('Etymon: Failed to apply workspace edit');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ch.appendLine(`applyEdit failed: ${message}`);
      vscode.window.showErrorMessage(`Etymon: Failed to apply edit: ${message}`);
    }
  });
  context.subscriptions.push(moveClassDisposable);

  const renameNamespaceDisposable = vscode.commands.registerCommand('etymon.renameNamespace', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !manager) {
      return;
    }

    const client = manager.getClientForDocument(editor.document);
    if (!client?.isRunning()) {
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
    if (confirmed === undefined || confirmed !== 'Rename') {
      return;
    }

    let result: RenameNamespaceResult;
    try {
      result = await client.sendRequest('workspace/executeCommand', {
        command: 'etymon.internal.renameNamespace',
        arguments: [uri, pos.line, pos.character, newNamespace],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ch.appendLine(`renameNamespace failed: ${message}`);
      vscode.window.showErrorMessage(`Etymon: Rename Namespace failed: ${message}`);
      return;
    }

    const edit = result?.workspaceEdit;
    if (!edit) {
      vscode.window.showInformationMessage('Etymon: Nothing to change');
      return;
    }

    try {
      const vsEdit = await client.protocol2CodeConverter.asWorkspaceEdit(edit);
      if (!vsEdit) {
        vscode.window.showErrorMessage('Etymon: Failed to convert workspace edit');
        return;
      }
      const success = await vscode.workspace.applyEdit(vsEdit);
      if (!success) {
        vscode.window.showErrorMessage('Etymon: Failed to apply workspace edit');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ch.appendLine(`applyEdit failed: ${message}`);
      vscode.window.showErrorMessage(`Etymon: Failed to apply edit: ${message}`);
    }
  });
  context.subscriptions.push(renameNamespaceDisposable);

  const updateServerNowDisposable = vscode.commands.registerCommand('etymon.updateServerNow', async () => {
    const storageUri = getStorageUri();
    if (!storageUri) {
      vscode.window.showErrorMessage('Etymon: cannot update server (no storage URI available)');
      return;
    }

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

    const storageUri = getStorageUri();
    const current = storageUri ? await getDownloadedServerStatus(storageUri.fsPath) : { binaryPath: undefined, version: undefined };
    
    if (manager) {
      statusLines.push(`Mode: ${manager.getMode()}`);
      statusLines.push(`Active clients: ${manager.getAllClients().length}`);
    }

    statusLines.push('');
    statusLines.push(`Downloaded current: ${current.binaryPath ?? '(none)'}`);
    statusLines.push(`Downloaded version: ${current.version ?? '(unknown)'}`);
    statusLines.push('');
    statusLines.push(`Dev override root: ${hardcodedDevRoot()}`);

    vscode.window.showInformationMessage(statusLines.join('\n'));
  });
  context.subscriptions.push(showServerStatusDisposable);

  vscode.workspace.onDidChangeWorkspaceFolders(async (event) => {
    if (!manager) {
      return;
    }
    try {
      for (const folder of event.removed) {
        await manager.stopForFolder(folder);
      }
      for (const folder of event.added) {
        await manager.startForFolder(folder);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ch.appendLine(`Workspace folders change handling failed: ${message}`);
    }
  });

  vscode.workspace.onDidChangeConfiguration(async (event) => {
    if (!manager || !event.affectsConfiguration('etymon.multiRootMode')) {
      return;
    }
    
    const cfg = vscode.workspace.getConfiguration('etymon');
    const newModeRaw = cfg.get<string>('multiRootMode')?.trim() || 'perFolder';
    const newMode: MultiRootMode = ['perFolder', 'shared'].includes(newModeRaw) 
      ? newModeRaw as MultiRootMode 
      : 'perFolder';
    const currentMode = manager.getMode();
    
    if (newMode !== currentMode) {
      ch.appendLine(`Multi-root mode changed from ${currentMode} to ${newMode}, restarting clients...`);
      manager.setMode(newMode);
      await manager.restartAll();
    }
  });

  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    ch.appendLine('No workspace folders found');
    return;
  }

  manager.startAll(folders).catch((error) => {
    ch.appendLine(`Failed to start Etymon client(s): ${error}`);
  });
}

export async function deactivate() {
  if (manager) {
    await manager.stopAll();
  }
}
