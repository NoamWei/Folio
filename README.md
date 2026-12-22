# Folio

An offline book reader for iPhone, installed from Safari as a web app. Opens EPUB, PDF and TXT.
Books are stored only on the device.

No build step for the app itself. After changing any file, run `node tools/build.mjs`
so the offline copy is refreshed, then commit `sw.js` with the change.

Run locally with `python3 -m http.server`.

Uses [foliate-js](https://github.com/johnfactotum/foliate-js) (MIT) and
[PDF.js](https://mozilla.github.io/pdf.js/) (Apache-2.0), both in `vendor/`, and
fonts under the licences in `fonts/`.
