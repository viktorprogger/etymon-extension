import * as vscode from 'vscode';
import { LanguageClient, LanguageClientOptions, ServerOptions } from 'vscode-languageclient/node';
import * as fs from 'fs/promises';
import * as path from 'path';

let client: LanguageClient | undefined;

export async function activate(context: vscode.ExtensionContext) {
  const ch = vscode.window.createOutputChannel('PHP LSP Client');
  context.subscriptions.push(ch);

  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    return;
  }

  const startClient = async (): Promise<LanguageClient | undefined> => {
    if (client?.isRunning()) {
      return client;
    }

    const cfg = vscode.workspace.getConfiguration('php-lsp');
    const serverRoot = cfg.get<string>('serverRoot') ?? '';
    const configuredServerPath = cfg.get<string>('serverPath') ?? '';

    const hasPhp = (await vscode.workspace.findFiles('**/*.php', '{**/vendor/**,**/.git/**}', 1)).length > 0;
    if (!hasPhp) {
      ch.appendLine('Server not started: workspace contains no PHP files');
      return undefined;
    }

    const storageUri = context.storageUri ?? context.globalStorageUri;
    if (!storageUri) {
      ch.appendLine('Server not started: no storageUri/globalStorageUri available');
      return undefined;
    }
    const dbUri = vscode.Uri.joinPath(storageUri, 'php-lsp.db');

    let serverOptions: ServerOptions | undefined;
    const bundledExeName = process.platform === 'win32' ? 'php-lsp.exe' : 'php-lsp';
    const bundledServerPath = context.asAbsolutePath(path.join('server', bundledExeName));

    if (configuredServerPath.trim().length > 0) {
      serverOptions = {
        command: configuredServerPath,
      };
      ch.appendLine(`Using configured serverPath: ${configuredServerPath}`);
    } else {
      try {
        await fs.access(bundledServerPath);
        if (process.platform !== 'win32') {
          try {
            await fs.chmod(bundledServerPath, 0o755);
          } catch (error) {
            ch.appendLine(`chmod failed for bundled server: ${error}`);
          }
        }
        serverOptions = {
          command: bundledServerPath,
        };
        ch.appendLine(`Using bundled server binary: ${bundledServerPath}`);
      } catch {
        const hardcodedRoot = '/home/viktor/projects/viktorprogger/php-lsp';
        const goRunRoot = serverRoot.trim().length > 0 ? serverRoot : hardcodedRoot;

        try {
          await fs.access(path.join(goRunRoot, 'main.go'));
          await fs.access(path.join(goRunRoot, 'go.mod'));
        } catch {
          vscode.window.showErrorMessage(
            `PHP LSP: server binary not found and Go sources not found at ${goRunRoot}. Configure php-lsp.serverPath or ensure Go sources exist.`,
          );
          ch.appendLine(`Server not started: no serverPath, no bundled binary, and Go sources not found at ${goRunRoot}`);
          return undefined;
        }

        serverOptions = {
          command: 'go',
          args: ['run', './main.go'],
          options: {
            cwd: goRunRoot,
          },
        };
        ch.appendLine(`Using go run with root: ${goRunRoot}`);
      }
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

    ch.appendLine(`Starting PHP LSP with workspace root: ${folder.uri.fsPath}`);
    client = new LanguageClient('php-lsp', 'PHP LSP', serverOptions, clientOptions);
    context.subscriptions.push(client);

    client.start();
    return client;
  };

  const showReferencesDisposable = vscode.commands.registerCommand(
    'php-lsp.showReferences',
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
    reindexDisposable = vscode.commands.registerCommand('php-lsp.reindexProject', async () => {
      const started = await startClient();
      if (!started?.isRunning()) {
        vscode.window.showErrorMessage('PHP LSP server is not running');
        return;
      }

      try {
        ch.appendLine('Executing reindex command...');
        await started.sendRequest('workspace/executeCommand', {
          command: 'php-lsp.internal.reindexProject',
        });
      } catch (error) {
        ch.appendLine(`Reindex command failed: ${error}`);
        vscode.window.showErrorMessage(`Failed to reindex project: ${error}`);
      }
    });
  } catch (error) {
    ch.appendLine(`Failed to register command php-lsp.reindexProject: ${error}`);
  }
  if (reindexDisposable) {
    context.subscriptions.push(reindexDisposable);
  }

  const moveClassDisposable = vscode.commands.registerCommand('php-lsp.moveClass', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return;
    }

    const started = await startClient();
    if (!started?.isRunning()) {
      vscode.window.showErrorMessage('PHP LSP server is not running');
      return;
    }

    const uri = editor.document.uri.toString();
    const pos = editor.selection.active;

    let info: any;
    try {
      info = await started.sendRequest('workspace/executeCommand', {
        command: 'php-lsp.internal.getMoveClassInfo',
        arguments: [uri, pos.line, pos.character],
      });
    } catch (error) {
      ch.appendLine(`getMoveClassInfo failed: ${error}`);
      vscode.window.showErrorMessage(`PHP LSP: Move Class failed: ${error}`);
      return;
    }

    if (!info?.currentNamespace || !info?.fullName) {
      vscode.window.showInformationMessage('PHP LSP: Move Class is not available for this symbol');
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
        command: 'php-lsp.internal.moveClass',
        arguments: [uri, pos.line, pos.character, newNamespace],
      });
    } catch (error) {
      ch.appendLine(`moveClass failed: ${error}`);
      vscode.window.showErrorMessage(`PHP LSP: Move Class failed: ${error}`);
      return;
    }

    const edit = result?.workspaceEdit;
    if (!edit) {
      vscode.window.showInformationMessage('PHP LSP: Nothing to change');
      return;
    }

    const newPath = result?.newPath;
    if (typeof newPath === 'string' && newPath.length > 0) {
      try {
        const dir = vscode.Uri.file(path.dirname(newPath));
        await vscode.workspace.fs.createDirectory(dir);
      } catch (error) {
        ch.appendLine(`createDirectory failed: ${error}`);
      }
    }

    try {
      const vsEdit = await started.protocol2CodeConverter.asWorkspaceEdit(edit);
      if (!vsEdit) {
        vscode.window.showErrorMessage('PHP LSP: Failed to convert workspace edit');
        return;
      }
      await vscode.workspace.applyEdit(vsEdit);
    } catch (error) {
      ch.appendLine(`applyEdit failed: ${error}`);
      vscode.window.showErrorMessage(`PHP LSP: Failed to apply edit: ${error}`);
    }
  });
  context.subscriptions.push(moveClassDisposable);

  const renameNamespaceDisposable = vscode.commands.registerCommand('php-lsp.renameNamespace', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return;
    }

    const started = await startClient();
    if (!started?.isRunning()) {
      vscode.window.showErrorMessage('PHP LSP server is not running');
      return;
    }

    const uri = editor.document.uri.toString();
    const pos = editor.selection.active;

    const docText = editor.document.getText();
    const m = docText.match(/^\s*namespace\s+([^;{]+)[;{]/m);
    const currentNamespace = m?.[1]?.trim() ?? '';
    if (!currentNamespace) {
      vscode.window.showInformationMessage('PHP LSP: Rename Namespace is not available for this file');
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
        command: 'php-lsp.internal.renameNamespace',
        arguments: [uri, pos.line, pos.character, newNamespace],
      });
    } catch (error) {
      ch.appendLine(`renameNamespace failed: ${error}`);
      vscode.window.showErrorMessage(`PHP LSP: Rename Namespace failed: ${error}`);
      return;
    }

    const edit = result?.workspaceEdit;
    if (!edit) {
      vscode.window.showInformationMessage('PHP LSP: Nothing to change');
      return;
    }

    try {
      const docChanges = Array.isArray(edit.documentChanges) ? edit.documentChanges : [];
      for (const dc of docChanges) {
        if (dc?.kind !== 'rename') {
          continue;
        }
        const newUri = typeof dc.newUri === 'string' ? vscode.Uri.parse(dc.newUri) : undefined;
        if (!newUri || newUri.scheme !== 'file') {
          continue;
        }
        const dir = vscode.Uri.file(path.dirname(newUri.fsPath));
        await vscode.workspace.fs.createDirectory(dir);
      }
    } catch (error) {
      ch.appendLine(`createDirectory failed: ${error}`);
    }

    try {
      const vsEdit = await started.protocol2CodeConverter.asWorkspaceEdit(edit);
      if (!vsEdit) {
        vscode.window.showErrorMessage('PHP LSP: Failed to convert workspace edit');
        return;
      }
      await vscode.workspace.applyEdit(vsEdit);
    } catch (error) {
      ch.appendLine(`applyEdit failed: ${error}`);
      vscode.window.showErrorMessage(`PHP LSP: Failed to apply edit: ${error}`);
    }
  });
  context.subscriptions.push(renameNamespaceDisposable);

  await startClient();
}

export async function deactivate() {
  if (client) {
    await client.stop();
  }
}
