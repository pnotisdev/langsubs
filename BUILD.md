# Building langsubs from this source

Needs Node 24 and npm; any operating system. No other tools and no network access apart from `npm ci`.

    npm ci
    npm run build

`dist/` then holds the extension, identical to the one submitted. esbuild bundles the files of `src/` without
minifying them. The entry points are listed in `tools/build.mjs`.

`data/unidic.bin` and `data/jmdict.bin` come with the source package sent to Mozilla; from the repository, make them
first with `npm run data` (see README.md). They are data, not code: the UniDic tokenizer dictionary and the JMdict
dictionary with word frequencies, packed by `tools/build-data.mjs`. The build copies them unchanged.

Libraries: `@breezystack/lamejs` (MP3 encoder), from npm, unmodified, pinned in `package-lock.json`.

What it does on the network: it talks to AnkiConnect on the user's own computer, reads the subtitle files of the
YouTube or Netflix video being watched, and, when the user adds a word to Anki, asks assets.languagepod101.com for
a recording of that word. `<all_urls>` is needed for `tabs.captureTab`, which takes a card's picture on Netflix.
