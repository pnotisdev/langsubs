# langsubs

Dual Japanese subtitles for YouTube and Netflix, with every word coloured by how well you know it in Anki.
A Firefox extension in the spirit of Migaku and Language Reactor. It runs on your own computer; the one thing
it asks of anyone else is JapanesePod101's recording of a word you add to Anki (off in Settings if you like).

- **Two subtitle lines** over the video, and a list of every line beside it, with its translation.
- **Anki colours**: red is not in Anki, blue a new card, yellow learning, purple related to a card you have,
  white known (or green, in Settings). The share you know is shown for each video.
- **Dictionary card** on hover, with the longest matching expression first, pitch accent and frequency in anime.
  From there: add a card to Anki, or mark the word as known or ignored.
- **Cards** with the line's own sound, a picture of the scene, furigana, translation, word audio and frequency.
  The line plays once while it is recorded, and the video then goes back to where it was.
- **Words** tab: what the video would teach you, most used first.
- **Furigana** only on words you don't know, on everything, or off.
- Previous line `A`, repeat `S`, next `D`, auto-pause `Q`, translation only on hover `W`.

## Install

1. `npm install`, then copy `data-sources.example.json` to `data-sources.json` and fill in the paths.
2. `npm run data` packs the dictionaries (about 20 s, once), and `npm run build` makes `dist/`.
3. In Firefox open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on…** and pick
   `dist/manifest.json`. Firefox removes it again when it closes; your settings stay.
4. Open Anki. Click the extension's icon to set the AnkiConnect address (default `http://127.0.0.1:9000`), the
   note types that hold your words, and where new cards go.

**To keep it installed**, Firefox needs Mozilla's signature. `npm run package` makes `packages/langsubs-<version>.zip`;
upload it at [addons.mozilla.org/developers](https://addons.mozilla.org/developers/) with "On your own" (it is then
not listed publicly), and open the signed `.xpi` you get back in Firefox. Mozilla also asks for the source: a zip of
`src/`, `tools/`, `data/`, `package.json`, `package-lock.json`, `README.md` and `BUILD.md`. Each new version needs a higher
`version` in `src/manifest.json`.

After changing the code: `npm run build`, then **Reload** in about:debugging, and reload the video page.

## How it works

| Part | What it does |
| --- | --- |
| `src/page/` | Runs in the page's world, next to the player: reads the subtitle tracks, seeks on Netflix |
| `src/subs/parse.js` | YouTube JSON, WebVTT and TTML/IMSC (with ruby) → timed lines |
| `src/engine/` | In the background page, shared by all tabs: tokenizer, Anki words, matcher, dictionary, new notes |
| `src/content/` | The overlay, list and card, the clock that follows the video, and `capture.js`, which records a line |

**Accuracy.** `tagger.js` is MeCab's algorithm on UniDic, and `matcher.js` is a port of Hondana's
`reader/known_words.py`. `test/parity.test.mjs` checks both against the originals, line by line; when you
change a matching rule in Hondana, change it here too. Readings of whole words are then checked against
JMdict, because UniDic reads some of them part by part (お父さん as おちちさん).

**Speed.** The dictionaries are typed arrays that load without parsing. A whole track is analysed once,
before it is needed. During playback a timer sleeps until the next line; nothing polls. After the first
read, only Anki notes that changed are read again. The dictionaries leave memory three minutes after the last video.

**Sound and pictures.** The sound is taken from the `<video>` with Web Audio, which Firefox also allows for
protected video, and saved as MP3. YouTube's picture is drawn from the video; Netflix's comes from Firefox's
screenshot of the tab, with everything else hidden for a moment. If something can't be had (a black picture, say),
the card is added without it and tells you.

**Anki.** Everything is read-only except the **+ Anki** button, which adds one note and its files.

## Tests

- `npm test`: unit tests, and parity if `test/make-reference.py` has been run with Hondana's Python.
- `node test/e2e-youtube.mjs`, `e2e-netflix.mjs [screenshot folder]`, `e2e-options.mjs`: the built extension in your
  Firefox with a temporary profile; cards go to a mock Anki. YouTube gives automated browsers no captions, so that
  test supplies its own. The Netflix test is a mock player with a video that is really encrypted, whose tone
  changes with every line, so that a recording shows which line it is of. They need `ffmpeg`.

## Credits

[asbplayer](https://github.com/asbplayer/asbplayer) (MIT) showed how to get the tracks from both players.
[lamejs](https://github.com/gideonstele/lamejs) (LGPL-3.0) makes the MP3s.
[UniDic](https://clrd.ninjal.ac.jp/unidic/) (BSD/LGPL/GPL), [JMdict](https://www.edrdg.org/jmdict/j_jmdict.html)
© EDRDG (CC BY-SA 4.0), frequencies from [Jiten](https://jiten.moe).

## Licence

The code in this repository is under the [MIT licence](LICENSE). That does not cover lamejs or the dictionary data,
which are not in the repository but do end up in a built extension; they keep the licences named above.
