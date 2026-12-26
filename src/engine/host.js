// The engine, in the background page: one tokenizer, dictionary and Anki word list shared by every tab.
import { Anki, fetchWords, noteTypes } from './anki.js';
import { Dictionary } from './dictionary.js';
import { Matcher } from './matcher.js';
import { tabPicture, toMp3, wordAudio } from './media.js';
import { fill, uses } from './note.js';
import { readPack } from './pack.js';
import { annotateLines, glosses, lookupAt } from './reader.js';
import { Tagger } from './tagger.js';

const IDLE_MS = 3 * 60_000;     // the dictionaries leave memory this long after the last tab does
const FRESH_MS = 60_000;        // word lists newer than this aren't read again for a new video

const load = name => fetch(browser.runtime.getURL(`data/${name}`)).then(response => response.arrayBuffer()).then(readPack);
const once = make => {
  let value;
  const get = () => value ??= Promise.resolve(make()).catch(error => { value = null; throw error; });
  get.forget = () => { value = null; };
  return get;
};
const tagger = once(() => load('unidic.bin').then(pack => new Tagger(pack)));
const dictionary = once(() => load('jmdict.bin').then(pack => new Dictionary(pack)));

// ---- saved words -----------------------------------------------------------------------------

const store = once(() => new Promise((resolve, reject) => {
  const request = indexedDB.open('langsubs', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('words');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
}));
async function database(mode, action) {
  const transaction = (await store()).transaction('words', mode), request = action(transaction.objectStore('words'));
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = transaction.onerror = () => reject(transaction.error);
  });
}

// ---- words from Anki -------------------------------------------------------------------------

const ports = new Set();
let settings = null;      // the "anki" settings
let words = null;         // fetchWords() result with "at"
let matcher = null;
let version = 0;          // changes whenever words may have a different state
let error = null;
let refreshing = null;

const summary = () => ({
  version, error, at: words?.at ?? null,
  counts: words && { known: words.known.length, learning: words.learning.length, new: words.new.length },
});
const broadcast = message => { for (const port of ports) port.postMessage(message); };
const same = (a, b) => ['known', 'learning', 'new'].every(status => a[status].length === b[status].length && a[status].every((word, i) => word === b[status][i]));

async function useWords(next) {
  const changed = !words || !same(words, next);
  words = next;
  if (changed || !matcher) {
    matcher = new Matcher(await tagger(), words);
    version++;
  }
}

function refresh(force = false) {
  if (refreshing) return refreshing;
  if (!force && words && Date.now() - words.at < FRESH_MS) return Promise.resolve();
  const wanted = settings, key = JSON.stringify(wanted);
  refreshing = (async () => {
    try {
      const next = await fetchWords(new Anki(wanted.url), wanted, words?.notes);
      if (key !== JSON.stringify(settings)) return; // the settings changed meanwhile; configure() reads again
      error = null;
      await useWords({ ...next, at: Date.now() });
      database('readwrite', saved => saved.put({ key, ...words }, 'anki')).catch(console.warn);
    } catch (problem) {
      error = problem.message;
    }
    broadcast({ type: 'words', ...summary() });
  })().finally(() => { refreshing = null; });
  return refreshing;
}

async function configure(next) {
  const key = JSON.stringify(next);
  if (JSON.stringify(settings) === key) return void refresh();
  const first = settings === null;
  settings = next;
  await refreshing;
  if (key !== JSON.stringify(settings)) return;
  words = matcher = null;
  if (first) {
    // The words of last time show at once, and whatever Anki has since is filled in.
    const saved = await database('readonly', all => all.get('anki')).catch(() => null);
    if (saved?.key === key) await useWords(saved);
  }
  refresh();
}

let configured = Promise.resolve();
const NO_WORDS = { known: [], learning: [], new: [] };

const requests = {
  hello({ anki }) {
    configured = configured.then(() => configure(anki));
    return configured.then(summary);
  },
  async annotate({ lines }) {
    await configured;
    // Without any words yet the lines still get readings and lookups.
    const [t, d] = await Promise.all([tagger(), dictionary()]);
    const current = version, result = annotateLines(matcher ?? new Matcher(t, NO_WORDS), lines, d);
    return { version: current, colored: !!matcher, lines: result };
  },
  async lookup({ text, start }) {
    const [t, d] = await Promise.all([tagger(), dictionary()]);
    return { ...lookupAt(t, d, text, start), labels: d.meta.labels };
  },
  async glosses({ forms }) {
    return glosses(await tagger(), await dictionary(), forms);
  },
  async refresh() {
    await refresh(true);
    return summary();
  },
  /** Why a note can't be added, asked before recording anything for it; null if it can. */
  async problem({ note, values }) {
    const [answer] = await new Anki(settings.url).call('canAddNotesWithErrorDetail', { notes: [{ ...note, fields: fill(note.fields, values) }] });
    return answer.canAdd ? null : answer.error;
  },
  picture: ({ rect, scale }, tabId) => tabPicture(tabId, { rect, scale }),
  /**
   * media: {recording, picture (buffers, or absent), name}. What can't be had is left out and named
   * in "missing"; the note is added all the same.
   */
  async addNote({ note, values, media }) {
    const anki = new Anki(settings.url), missing = [], filled = { ...values };
    const store = (filename, data) => anki.call('storeMediaFile', { filename, data: new Uint8Array(data).toBase64() });
    const said = uses(note.fields, 'wordAudio') ? wordAudio(values.word, values.reading).catch(() => null) : null;
    if (uses(note.fields, 'audio')) {
      const sound = media.recording && await toMp3(media.recording);
      if (sound) filled.audio = `[sound:${await store(`${media.name}.mp3`, sound)}]`; else missing.push('sentence audio');
    }
    if (uses(note.fields, 'picture')) {
      if (media.picture) filled.picture = `<img src="${await store(`${media.name}.jpg`, media.picture)}">`; else missing.push('picture');
    }
    if (said) {
      const sound = await said;
      if (sound) filled.wordAudio = `[sound:${await store(`langsubs_word_${values.word}_${values.reading}.mp3`, sound)}]`; else missing.push('word audio');
    }
    const id = await anki.call('addNote', { note: { ...note, fields: fill(note.fields, filled) } });
    refresh(true);
    return { id, missing };
  },
  noteTypes: ({ url }) => noteTypes(new Anki(url)),
  decks: ({ url }) => new Anki(url).call('deckNames'),
};

// ---- connections -----------------------------------------------------------------------------

let idle = 0;
function rest() {
  for (const kept of [tagger, dictionary]) kept.forget();
  settings = words = matcher = null; // the next video starts from the saved words
}
browser.runtime.onConnect.addListener(port => {
  if (port.name !== 'engine') return;
  clearTimeout(idle);
  ports.add(port);
  port.onMessage.addListener(async ({ id, type, ...params }) => {
    let answer;
    try {
      answer = { id, result: await requests[type](params, port.sender?.tab?.id) };
    } catch (problem) {
      console.warn(type, problem);
      answer = { id, error: problem.message };
    }
    if (ports.has(port)) port.postMessage(answer);
  });
  port.onDisconnect.addListener(() => {
    ports.delete(port);
    if (!ports.size) idle = setTimeout(rest, IDLE_MS);
  });
});
