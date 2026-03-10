# Etymon

Etymon is a VS Code extension that runs the Etymon PHP language server.

## Server resolution order

The extension starts the server using the following deterministic precedence:

1. Dev override: if `~/projects/viktorprogger/php-lsp/main.go` exists and `go` is available, it runs `go run .` in that directory.
2. If `etymon.serverPath` is configured and exists, it runs that binary.
3. Otherwise, it downloads a prebuilt server binary from GitHub Releases into VS Code global storage and runs it.

## Settings

- `etymon.serverPath`: absolute path to a local server binary.
- `etymon.serverRoot`: optional override for the Go sources root used for `go run`.
- `etymon.server.autoUpdate`: automatically download the latest stable server.
- `etymon.server.version`: pin a specific server tag (e.g. `v0.1.1`). Empty means latest.
- `etymon.server.githubRepo`: GitHub repo that hosts server releases.
- `etymon.multiRootMode`: multi-root workspace mode (default: `perFolder`).
  - `perFolder`: separate LSP process and index per workspace folder (default).
  - `shared`: single LSP process with combined index for all workspace folders.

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

- `Etymon: Restart Server`
- `Etymon: Reindex Project`
- `Etymon: Move Class`
- `Etymon: Rename Namespace`
- `Etymon: Update Server Now`
- `Etymon: Show Server Status`
