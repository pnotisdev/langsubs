// Settings live in browser.storage.local; anything not saved has its default.
export const DEFAULTS = {
  anki: {
    url: 'http://127.0.0.1:9000',
    search: '',            // extra Anki search for the cards that count, such as "deck:日本語"
    knownInterval: 21,     // days at which a card's word counts as known
    wordFields: {          // note type → the field holding its word
      'Kaishi 1.5k': 'Word', 'Japanese sentences': 'VocabKanji', 'Lapis Simplified': 'Expression', 'JLPT Tango N5 Japanese': 'Expression',
      'JlabNote-JlabConverted-1': 'Jlab-Lemma', 'JlabNote-JlabConverted-1+': 'Jlab-Lemma',
    },
    wordListFields: ['Jlab-Lemma'],             // fields listing every word of a sentence
    wordCardsOnly: ['JLPT Tango N5 Japanese'],  // note types mixing word and sentence cards: sentences skipped
  },
  mining: {
    deck: '日本語::Mining', model: 'Lapis Simplified',
    fields: {
      Expression: '{word}', ExpressionReading: '{reading}', ExpressionAudio: '{wordAudio}', SelectionText: '{word}', MainDefinition: '{meaning}', DefinitionPicture: '{picture}',
      Sentence: '{sentence}', SentenceFurigana: '{furigana}', SentenceEnglish: '{translation}', SentenceAudio: '{audio}', FreqSort: '{frequency}',
    },
    tags: 'langsubs',
  },
  enabled: true,
  panel: true,             // the subtitle list
  panelWidth: 380,
  translationLanguage: 'en',
  translation: 'show',     // show | hover | hide
  furigana: 'unknown',     // all | unknown (words you don't know) | none
  colors: { unknown: '#ff7b7b', new: '#7db1ff', learning: '#ffd447', known: '#7fdc8e', related: '#c4a1ff' },
  colorKnown: false,       // known words stay white, so that the others stand out
  fontScale: 1,
  position: 8,             // subtitle distance from the bottom, % of the video's height
  autoPause: false,
  pauseOnHover: true,
  shortcuts: true,         // A previous, S repeat, D next, Q auto-pause, W translation
};

const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
// Maps the user edits as a whole; merging would bring removed entries back.
const WHOLE = new Set(['wordFields', 'fields']);

function merge(defaults, saved) {
  const result = structuredClone(defaults);
  for (const [key, value] of Object.entries(saved ?? {})) {
    if (key in defaults) result[key] = isObject(defaults[key]) && !WHOLE.has(key) ? merge(defaults[key], value) : value;
  }
  return result;
}

export async function loadSettings() {
  const { settings, overrides } = await browser.storage.local.get(['settings', 'overrides']);
  return { settings: merge(DEFAULTS, settings), overrides: overrides ?? {} };
}

export async function saveSettings(changes) {
  const { settings = {} } = await browser.storage.local.get('settings');
  await browser.storage.local.set({ settings: { ...settings, ...changes } });
}

/** Words marked by hand: "known" or "ignored"; null removes the mark. */
export async function setOverride(word, value) {
  const { overrides = {} } = await browser.storage.local.get('overrides');
  if (value) overrides[word] = value; else delete overrides[word];
  await browser.storage.local.set({ overrides });
}

export function onSettings(listener) {
  const changed = (changes, area) => { if (area === 'local' && (changes.settings || changes.overrides)) loadSettings().then(listener); };
  browser.storage.onChanged.addListener(changed);
}
