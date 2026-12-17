# Working on CueDeck

## Building

Node 20 or newer, no npm packages. The PDF guide needs Chrome or Edge; the Windows installer needs
[Inno Setup 6](https://jrsoftware.org/isinfo.php).

```bash
node build-release.js          # dist/CueDeck-<version>.zip: the plugin, the grandMA3 files, the profiles, the guide
node build-installer.js        # the zip above, then dist/CueDeck-Setup-<version>.exe (Windows, Inno Setup 6)
node build-profiles.js         # profiles/*.streamDeckProfile only
node tests/run.js              # every test in tests/
node tools/readme-images.js    # docs/images/*.png — drawn by the plugin itself (needs Chrome or Edge)
node tools/wiki-images.js      # docs/images/wiki/*.png
node build-wiki.js             # ../CueDeck-wiki: the wiki pages (a clone of the wiki repository)
```

`build-release.js` stops if the Stream Deck plugin and the grandMA3 plugin disagree on the protocol version, or if a
file that would ship contains an absolute user path, an e-mail address, or one of the words listed in
`release-check.local.json` (git-ignored; a list of strings such as a user name or the name of a show).

## Making a release

1. Raise `Version` in `app.cuedeck.sdPlugin/manifest.json` and add the version to `CHANGELOG.md`.
2. `node tests/run.js`, then `node build-installer.js`.
3. On GitHub, draft a release tagged `v<version>` and attach `dist/CueDeck-Setup-<version>.exe` and
   `dist/CueDeck-<version>.zip`.

## Where things are

- `app.cuedeck.sdPlugin/` — the Stream Deck plugin: `plugin.js` (one file, no libraries), `pi/` (settings pages),
  `ma3/CueDeck.lua` (the grandMA3 plugin; `ma3/plugin-xml.js` wraps it in the XML grandMA3 imports).
  `ma3/MA3Deck.lua` is a small shim for old development show files; it is not shipped.
- `SCRIPT_VERSION` in `plugin.js` and `VERSION` in `CueDeck.lua` must be the same number. Raise both when the two
  halves exchange something new. When they differ and grandMA3 runs on the same computer, the Stream Deck plugin
  tells the running grandMA3 plugin to reload itself from the plugin folder.
- `installer/CueDeck.iss` — the Inno Setup script; `build-installer.js` passes it the version and the files.
- `manual/install-guide.html` — the PDF guide (`build-manual.js`).
- `wiki/` — the source of the GitHub wiki.
- `tests/` — sandbox tests: they run the real `plugin.js` against a fake Stream Deck and a fake grandMA3. No ports are
  opened and nothing is written in the repository.
- Code comments are in Norwegian, everything a user sees is in English.

## Developing against a live Stream Deck

Link the plugin folder instead of installing it (Windows, as the same user as the Stream Deck app):

```powershell
New-Item -ItemType Junction -Path "$env:APPDATA\Elgato\StreamDeck\Plugins\app.cuedeck.sdPlugin" -Target "<repo>\app.cuedeck.sdPlugin"
```

Restart the Stream Deck app after changing `plugin.js`, the settings pages or the manifest. Never install a built
`.streamDeckPlugin` (or run the installer) while that link is in place: the Stream Deck app replaces the folder, and
can delete through the link into your working copy.
