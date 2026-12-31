# Changelog

## 0.3.0

- Handle zero-usage code lens references safely: `php-etymon.showReferences` now treats
  `null`, `undefined`, or empty reference locations from the server as a no-op while
  preserving single- and multi-reference navigation.
- Compatible with PHP Etymon Server 0.4.0.

## 0.2.1

- Point server downloads at the renamed `viktorprogger/etymon` repository.
- Verify Darwin archives against `checksums-darwin.txt` as well as `checksums.txt`.

## 0.2.0

- Code lens references keep working with PHP Etymon 0.3.0: the server emits the editor
  `editor.action.showReferences` command, and the extension converts its JSON arguments to
  native VS Code types via language client middleware.
- Multi-root workspace support with per-folder and shared modes
- Initial Marketplace packaging and automatic server download/update.
