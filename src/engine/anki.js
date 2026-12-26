// Words and their review state from AnkiConnect. The queries and field rules are Hondana's.
//
// The first read takes every note. After that only notes whose modification time changed are read
// again, so a refresh is a few quick questions and can run each time a video opens.

const HIDDEN_RUBY = /<(rt|rp)\b[^>]*>.*?<\/\1>/gis;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const BATCH = 1000;

export function fieldText(value) {
  // Ruby readings are annotations, not part of the expression.
  return value.replace(HIDDEN_RUBY, '').replace(/<[^>]*>/g, '').replace(/&(#x?[\da-f]+|\w+);/gi, (entity, name) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? entity;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

/** "<b>家賃</b>[2]", " 持[も]つ" and "（カレンダーが）掛かる" become 家賃, 持つ and 掛かる. */
export const cleanWord = value => fieldText(value).replace(/\[[^\]]*\]|[(（][^)）]*[)）]/g, '').replace(/\s+/g, '');

export function noteWords(note, settings) {
  const field = settings.wordFields[note.modelName];
  const value = fieldText(note.fields?.[field]?.value ?? '').trim();
  let parts = [value];
  if (settings.wordListFields.includes(field)) parts = value.split(/\s+/);
  else if (settings.wordCardsOnly.includes(note.modelName) && /\s/.test(value)) return [];
  return parts.map(cleanWord).filter(Boolean);
}

export class Anki {
  constructor(url) { this.url = url; }

  async call(action, params = {}) {
    let reply;
    try {
      const response = await fetch(this.url, {
        method: 'POST', body: JSON.stringify({ action, version: 6, params }), signal: AbortSignal.timeout(20000),
      });
      reply = await response.json();
    } catch (error) {
      throw new Error(`Anki isn't answering at ${this.url}. Is it open, with AnkiConnect on that port?`, { cause: error });
    }
    if (reply?.error) throw new Error(`AnkiConnect: ${reply.error}`);
    return reply.result;
  }

  /** Several [action, params] in one request: AnkiConnect drops connections when many arrive at once. */
  async all(calls) {
    const replies = await this.call('multi', { actions: calls.map(([action, params = {}]) => ({ action, version: 6, params })) });
    return replies.map(reply => {
      if (reply?.error) throw new Error(`AnkiConnect: ${reply.error}`);
      return reply.result;
    });
  }
}

function queries({ search, knownInterval, wordFields, wordListFields }) {
  const quote = name => `"note:${name}"`;
  const notes = `${search} (${Object.keys(wordFields).map(quote).join(' OR ')})`;
  const lists = Object.entries(wordFields).filter(([, field]) => wordListFields.includes(field)).map(([name]) => `-${quote(name)}`);
  return {
    // Suspended cards count by how far they got: most are duplicates, but some are a word's only card.
    known: `${notes} -is:new prop:ivl>=${knownInterval}`,
    learning: `${notes} -is:new prop:ivl<${knownInterval}`,
    // Waiting cards that will come up; a waiting sentence card doesn't make each of its words a card.
    new: `${notes} is:new -is:suspended ${lists.join(' ')}`,
  };
}

/**
 * {known, learning, new, notes}: each word is in its best list only. notes is kept for the next
 * call ({noteId: [modified, words]}), which then reads only what changed.
 */
export async function fetchWords(anki, settings, previous = {}) {
  if (!Object.keys(settings.wordFields).length) throw new Error('No note types are chosen in the settings');
  const wanted = queries(settings), statuses = ['known', 'learning', 'new'];
  const ids = await Promise.all(statuses.map(status => anki.call('findNotes', { query: wanted[status] })));
  const every = [...new Set(ids.flat())];

  const modified = new Map();
  try {
    for (let i = 0; i < every.length; i += 10 * BATCH) {
      for (const { noteId, mod } of await anki.call('notesModTime', { notes: every.slice(i, i + 10 * BATCH) })) modified.set(noteId, mod);
    }
  } catch { /* an older AnkiConnect: every note is read each time */ }

  const notes = {}, changed = [];
  for (const id of every) {
    const old = previous[id];
    if (old && modified.has(id) && old[0] === modified.get(id)) notes[id] = old;
    else changed.push(id);
  }
  for (let i = 0; i < changed.length; i += BATCH) {
    for (const note of await anki.call('notesInfo', { notes: changed.slice(i, i + BATCH) })) {
      if (note.noteId) notes[note.noteId] = [modified.get(note.noteId) ?? note.mod ?? 0, noteWords(note, settings)];
    }
  }
  const result = { notes, read: changed.length }, better = new Set();
  statuses.forEach((status, i) => {
    const words = new Set(ids[i].flatMap(id => notes[id]?.[1] ?? []));
    result[status] = [...words].filter(word => !better.has(word)).sort();
    for (const word of words) better.add(word);
  });
  return result;
}

const WORD_FIELD_NAMES = ['expression', 'word', 'vocabkanji', 'vocabulary-kanji', 'vocab', 'vocabulary', 'jlab-lemma', 'key', 'target word', 'front'];
const HAS_JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/;

/** Note types that have Japanese notes, with their fields, samples and the field likely holding the word. */
export async function noteTypes(anki) {
  const names = await anki.call('modelNames');
  const every = await anki.all(names.map(name => ['findNotes', { query: `"note:${name}"` }]));
  const used = names.map((name, i) => [name, every[i]]).filter(([, ids]) => ids.length);
  const details = await anki.all(used.flatMap(([name, ids]) => [['modelFieldNames', { modelName: name }], ['notesInfo', { notes: ids.slice(0, 5) }]]));
  const found = used.map(([name, ids], i) => {
    const fields = details[i * 2], notes = details[i * 2 + 1];
    const samples = Object.fromEntries(fields.map(field => [field, notes.map(note => cleanWord(note.fields?.[field]?.value ?? '').slice(0, 30)).filter(Boolean)]));
    if (!Object.values(samples).flat().some(value => HAS_JAPANESE.test(value))) return null;
    const usual = WORD_FIELD_NAMES.map(wanted => fields.find(field => field.toLowerCase() === wanted))
      .find(field => field && samples[field].some(value => HAS_JAPANESE.test(value)));
    const score = field => samples[field].filter(value => HAS_JAPANESE.test(value) && value.length <= 12).length / Math.max(1, samples[field].length);
    const best = fields.reduce((a, b) => score(b) > score(a) ? b : a);
    return { name, notes: ids.length, fields, samples, suggested: usual ?? (score(best) >= 0.5 ? best : null) };
  });
  return found.filter(Boolean).sort((a, b) => b.notes - a.notes);
}
