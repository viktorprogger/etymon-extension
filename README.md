# Etymon

Etymon is a VS Code extension that runs the Etymon PHP language server.

## Server resolution order

The extension starts the server using the following deterministic precedence:

1. Dev override: if `~/projects/viktorprogger/php-lsp/main.go` exists and `go` is available, it runs `go run .` in that directory.
2. If `etymon.serverPath` is configured and exists, it runs that binary.
3. Otherwise, it downloads a prebuilt server binary from GitHub Releases into VS Code global storage and runs it.

## System Requirements

- **Node.js**: v18 or higher (required for VS Code extensions)
- **VS Code**: Latest stable version recommended
- **Operating Systems**: Linux, macOS, Windows

## Settings

- `etymon.serverPath`: absolute path to a local server binary.
- `etymon.serverRoot`: optional override for the Go sources root used for `go run`.
- `etymon.server.autoUpdate`: automatically download the latest stable server (default: `true`).
- `etymon.server.version`: pin a specific server tag (e.g. `v0.1.1`). Empty means latest.
- `etymon.server.githubRepo`: GitHub repo that hosts server releases.
- `etymon.multiRootMode`: multi-root workspace mode (default: `perFolder`).
  - `perFolder`: separate LSP process and index per workspace folder (default).
  - `shared`: single LSP process with combined index for all workspace folders.

### Configuration Examples

**Basic configuration** (uses auto-downloaded server):
```json
{
  "etymon.server.autoUpdate": true
}
```

**Pin a specific server version**:
```json
{
  "etymon.server.version": "v0.1.1",
  "etymon.server.autoUpdate": false
}
```

**Use a local server binary**:
```json
{
  "etymon.serverPath": "/path/to/etymon-server"
}
```

**Multi-root workspace in shared mode**:
```json
{
  "etymon.multiRootMode": "shared"
}
```

**Development setup** (uses `go run` from local sources):
```json
{
  "etymon.serverRoot": "/home/user/projects/php-lsp"
}
```

## Multi-Root Workspace Support

Etymon supports VS Code multi-root workspaces (when multiple project folders are open in one window).

**Per-Folder Mode (default):**
- Each workspace folder gets its own LSP server process and separate index.
- Provides complete isolation between projects.
- Best for unrelated projects or when you want independent indexing.

**Shared Mode:**
- Single LSP server process indexes all workspace folders together.
- Useful when folders are related parts of the same codebase.
- Symbols and references work across all folders.

To change the mode, set `etymon.multiRootMode` in your settings.

## Commands

- `Etymon: Restart Server` - Restart all language server instances
- `Etymon: Reindex Project` - Force reindexing of the current project
- `Etymon: Move Class` - Move a class to a different namespace
- `Etymon: Rename Namespace` - Rename a namespace across the project
- `Etymon: Update Server Now` - Manually check for and install server updates
- `Etymon: Show Server Status` - Display current server status and configuration

## Troubleshooting

### Server not starting

1. **Check the Output panel**: Open "View → Output" and select "Etymon" from the dropdown to see detailed logs.
2. **Verify PHP files exist**: The extension only starts for folders containing `.php` files or `composer.json`.
3. **Check server binary**: Run `Etymon: Show Server Status` to verify the server binary path and version.
4. **Manual restart**: Try `Etymon: Restart Server` to restart the language server.

### Indexing issues

- **Force reindex**: Use `Etymon: Reindex Project` to rebuild the project index.
- **Check workspace folders**: Ensure your PHP project is properly opened as a workspace folder.
- **Multi-root conflicts**: If using multiple workspace folders, try switching between `perFolder` and `shared` modes.

### Performance issues

- **Large projects**: Consider using `perFolder` mode for better isolation.
- **Slow indexing**: Check the Output panel for progress. Initial indexing may take time for large codebases.

### Server updates failing

1. **Check internet connection**: Auto-update requires internet access to GitHub.
2. **Manual update**: Use `Etymon: Update Server Now` to trigger an update manually.
3. **Use local binary**: Set `etymon.serverPath` to use a manually downloaded server binary.

### Common errors

- **"Etymon server is not running"**: The server failed to start. Check the Output panel for errors.
- **"No workspace folders found"**: Open a folder containing PHP files in VS Code.
- **"Failed to resolve server"**: Server binary couldn't be found or downloaded. Check network and permissions.

### Getting help

If issues persist:
1. Check the Output panel ("Etymon" channel) for detailed error messages
2. Run `Etymon: Show Server Status` to gather diagnostic information
3. Report issues on the [GitHub repository](https://github.com/viktorprogger/php-lsp-extension)
