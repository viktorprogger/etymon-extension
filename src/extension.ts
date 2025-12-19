import * as vscode from 'vscode';
import { LanguageClient, LanguageClientOptions, ServerOptions } from 'vscode-languageclient/node';

export async function activate(context: vscode.ExtensionContext) {
  const ch = vscode.window.createOutputChannel('PHP LSP Client');
  context.subscriptions.push(ch);

  let client: LanguageClient | undefined;

  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    return;
  }

  const startClient = async (): Promise<LanguageClient | undefined> => {
    if (client?.isRunning()) {
      return client;
    }

    const serverRoot = vscode.workspace.getConfiguration('php-lsp').get<string>('serverRoot') ?? '/home/viktor/projects/viktorprogger/php-lsp';
    if (!serverRoot) {
      vscode.window.showErrorMessage('PHP LSP: configure php-lsp.serverRoot to start the server');
      ch.appendLine('Server not started: php-lsp.serverRoot is not configured');
      return undefined;
    }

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

    const serverOptions: ServerOptions = {
      command: 'go',
      args: ['run', './main.go'],
      options: {
        cwd: serverRoot,
      },
    };

    const clientOptions: LanguageClientOptions = {
      documentSelector: [{ scheme: 'file', language: 'php' }],
      workspaceFolder: folder,
      initializationOptions: {
        dbPath: dbUri.fsPath,
      },
      outputChannel: ch,
      traceOutputChannel: ch,
    };

    ch.appendLine(`Starting PHP LSP with workspace root: ${folder.uri.fsPath}, server root: ${serverRoot}`);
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

  await startClient();
}

export function deactivate() {}
