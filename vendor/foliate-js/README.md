Vendored from https://github.com/johnfactotum/foliate-js at commit
78914aef4466eb960965702401634c2cb348e9b1 (MIT, see LICENSE).

Local changes:

- `paginator.js`: ignore touch jitter, leave text selection alone, snap only
  after a real drag, slightly faster page animation (marked "Folio patch").
- `view.js`: `makeBook` only loads EPUB; other format loaders are not vendored.
