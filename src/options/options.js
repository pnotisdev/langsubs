import { Anki, noteTypes } from '../engine/anki.js';
import { el } from '../content/dom.js';
import { STATUS_LABELS } from '../content/words.js';
import { loadSettings, saveSettings, setOverride } from '../settings.js';

const $ = id => document.getElementById(id);
const VALUES = [['', '—'], ['{word}', 'Word'], ['{reading}', 'Reading'], ['{meaning}', 'Meaning'], ['{wordAudio}', 'Word audio (JapanesePod101)'], ['{frequency}', 'Frequency rank'], ['{sentence}', 'Sentence'], ['{furigana}', 'Sentence with furigana'], ['{audio}', 'Sentence audio'], ['{picture}', 'Picture from the video'], ['{translation}', 'Translation'], ['{title}', 'Video title'], ['{url}', 'Video address']];
let settings, overrides;
let types = [];

const save = changes => { Object.assign(settings, changes); return saveSettings(changes); };
const saveAnki = changes => save({ anki: { ...settings.anki, ...changes } });
const saveMining = changes => save({ mining: { ...settings.mining, ...changes } });

function bind(id, value, store) {
  const input = $(id), box = input.type === 'checkbox';
  if (box) input.checked = value; else input.value = value;
  input.addEventListener('change', () => { if (input.checkValidity()) store(box ? input.checked : ['number', 'range'].includes(input.type) ? Number(input.value) : input.value.trim()); });
}

function start() {
  bind('url', settings.anki.url, async url => { await saveAnki({ url: url.replace(/\/+$/, '') }); connect(); });
  bind('knownInterval', settings.anki.knownInterval, knownInterval => saveAnki({ knownInterval }));
  bind('search', settings.anki.search, search => saveAnki({ search }));
  bind('tags', settings.mining.tags, tags => saveMining({ tags }));
  bind('colorKnown', settings.colorKnown, colorKnown => save({ colorKnown }));
  bind('panelWidth', settings.panelWidth, panelWidth => save({ panelWidth }));
  bind('translationLanguage', settings.translationLanguage, language => language && save({ translationLanguage: language }));
  bind('enabled', settings.enabled, enabled => save({ enabled }));

  $('colors').append(...['unknown', 'new', 'learning', 'known', 'related'].map(status => el('label', {},
    el('input', { type: 'color', value: settings.colors[status], onchange: event => save({ colors: { ...settings.colors, [status]: event.target.value } }) }), STATUS_LABELS[status])));
  renderMarks();
  connect();
}

function renderMarks() {
  const marked = Object.entries(overrides);
  $('marks').replaceChildren(...(marked.length ? marked.map(([word, value]) => el('button', { title: 'Remove this mark', onclick: async () => {
    delete overrides[word];
    await setOverride(word, null);
    renderMarks();
  } }, word, ' ', el('small', {}, value))) : ['None yet. Hover a word in the subtitles to mark it as known or ignored.']));
}

async function connect() {
  const anki = new Anki(settings.anki.url), status = $('status');
  status.className = 'status';
  status.textContent = 'Connecting…';
  try {
    const found = await noteTypes(anki), decks = await anki.call('deckNames');
    types = found;
    status.classList.add('good');
    status.textContent = `Connected. ${types.reduce((total, type) => total + type.notes, 0).toLocaleString()} notes with Japanese in ${types.length} note types.`;
    renderTypes();
    renderMining(decks);
  } catch (error) {
    status.classList.add('bad');
    status.textContent = error.message;
  }
}

function renderTypes() {
  const { wordFields } = settings.anki;
  const chosen = type => type.name in wordFields;
  $('noteTypes').replaceChildren(...[...types].sort((a, b) => chosen(b) - chosen(a)).map(type => {
    const field = wordFields[type.name] ?? type.suggested ?? type.fields[0], { wordListFields, wordCardsOnly } = settings.anki;
    const samples = el('small', { lang: 'ja' }, `${type.notes.toLocaleString()} notes: ${(type.samples[field] ?? []).slice(0, 4).join('、') || 'empty'}`);
    const update = () => {
      const next = { ...settings.anki.wordFields };
      if (on.checked) next[type.name] = select.value; else delete next[type.name];
      row.classList.toggle('on', on.checked);
      samples.textContent = `${type.notes.toLocaleString()} notes: ${(type.samples[select.value] ?? []).slice(0, 4).join('、') || 'empty'}`;
      const toggle = (list, value, include) => [...list.filter(item => item !== value), ...(include ? [value] : [])];
      saveAnki({
        wordFields: next,
        wordListFields: on.checked ? toggle(settings.anki.wordListFields, select.value, list.checked) : settings.anki.wordListFields,
        wordCardsOnly: toggle(settings.anki.wordCardsOnly, type.name, on.checked && only.checked),
      });
    };
    const on = el('input', { type: 'checkbox', checked: chosen(type), onchange: update, 'aria-label': type.name });
    const select = el('select', { onchange: update, 'aria-label': `Word field of ${type.name}` }, ...type.fields.map(name => el('option', { value: name, selected: name === field }, name)));
    const list = el('input', { type: 'checkbox', checked: wordListFields.includes(field), onchange: update });
    const only = el('input', { type: 'checkbox', checked: wordCardsOnly.includes(type.name), onchange: update });
    const row = el(`div.type${chosen(type) ? '.on' : ''}`, {}, on, el('span', {}, type.name), select, samples, el('div.modes', {}, el('label', {}, list, 'Word list'), el('label', {}, only, 'Words only')));
    return row;
  }));
}

function renderMining(decks) {
  const options = (values, value) => [...new Set([value, ...values])].map(name => el('option', { value: name, selected: name === value }, name));
  $('deck').replaceChildren(...options(decks, settings.mining.deck));
  $('deck').onchange = event => saveMining({ deck: event.target.value });
  $('model').replaceChildren(...options(types.map(type => type.name), settings.mining.model));
  $('model').onchange = event => { saveMining({ model: event.target.value, fields: {} }); renderFields(); };
  renderFields();
}

function renderFields() {
  const type = types.find(({ name }) => name === settings.mining.model);
  $('fields').replaceChildren(...(type?.fields ?? []).map(name => el('label', {}, el('span', {}, name), el('select', {
    onchange: event => {
      const fields = { ...settings.mining.fields };
      if (event.target.value) fields[name] = event.target.value; else delete fields[name];
      saveMining({ fields });
    },
  }, ...VALUES.map(([value, label]) => el('option', { value, selected: (settings.mining.fields[name] ?? '') === value }, label))))));
}

loadSettings().then(saved => {
  ({ settings, overrides } = saved);
  start();
});
