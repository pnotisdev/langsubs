// Turns subtitle lines into what the interface draws. Plain data in and out, so it is testable
// without a browser and cheap to send between processes.
import { furigana, hiragana, surfaceReading, usualReading, KANJI } from './kana.js';

export const STATUS = { neutral: 0, unknown: 1, new: 2, learning: 3, known: 4, related: 5 };
const PASSAGE = 200; // lines whose names are looked for together

/**
 * Readings over kanji. Those the subtitles themselves give (Netflix ruby) win; then a whole word
 * or expression is read as JMdict says, since UniDic reads its parts one by one (この前 as このぜん).
 */
function ruby(word, text, official, dictionary) {
  const inside = official?.filter(([start, end]) => start >= word.start && end <= word.end);
  if (inside?.length) {
    const pieces = [];
    let cursor = word.start;
    for (const [start, end, reading] of inside) {
      if (cursor < start) pieces.push([text.slice(cursor, start)]);
      pieces.push([text.slice(start, end), reading]);
      cursor = end;
    }
    if (cursor < word.end) pieces.push([text.slice(cursor, word.end)]);
    return pieces;
  }
  const written = text.slice(word.start, word.end);
  if (!KANJI.test(written)) return 0;
  if (dictionary && word.tokens.length > 1) {
    const readings = dictionary.readings(written);
    if (readings.length && !readings.includes(word.tokens.map(token => surfaceReading(token) ?? token.surface).map(hiragana).join(''))) return furigana(written, readings[0]);
  }
  const pieces = [];
  for (const piece of word.tokens.flatMap(token => furigana(token.surface, surfaceReading(token)))) {
    const last = pieces[pieces.length - 1];
    if (last && last.length === 1 && piece.length === 1) last[0] += piece[0]; else pieces.push(piece);
  }
  return pieces;
}

// えっ, うっ, ふっ, ヘヘ, あー: sounds rather than words to learn.
const isGrunt = ({ token }, written) => /^([\u3040-\u30fa])(?:[っッ]|[ーっッ〜～]+)$/.test(written) || (token.pos1 === '感動詞' && /^([\u3040-\u30fa])\1*[ーっッ〜～]*$/.test(written));

/**
 * UniDic takes some words apart to their last characters (女子|大|生). Where two or more such endings
 * follow each other and JMdict has the whole, it is one word: known if all of it is.
 */
function joinEndings(words, text, dictionary) {
  const result = [], isEnding = word => word?.token.pos1 === '接尾辞' && word.end - word.start === 1 && KANJI.test(text[word.start]);
  for (let i = 0; i < words.length; i++) {
    let j = i + 1;
    while (isEnding(words[j]) && words[j].start === words[j - 1].end) j++;
    const form = text.slice(words[i].start, words[j - 1].end);
    if (j - i < 3 || words[i].token.pos1 !== '名詞' || !dictionary.readings(form).length) { result.push(words[i]); continue; }
    const parts = words.slice(i, j);
    result.push({ ...parts[0], end: parts.at(-1).end, tokens: parts.flatMap(part => part.tokens), key: [form, form], card: null, status: parts.every(part => part.status === 'known') ? 'known' : 'unknown' });
    i = j - 1;
  }
  return result;
}

// "（新一）ごめん！": subtitles for the hard of hearing name who speaks.
const SPEAKER = /(?:^|[\s\u3000])[（(]([\u4e00-\u9fff々]{2,5}|[ァ-ヺー]{2,10})[)）]/g;

/** The speakers that are names, which is those JMdict doesn't have (it has 不良 and 女性). */
function speakers(lines, dictionary) {
  const labels = new Set(lines.flatMap(([text]) => Array.from(text.matchAll(SPEAKER), match => match[1])));
  return [...labels].filter(label => !dictionary.find(label).length);
}

/**
 * lines: [text, official ruby?][] → for each line its words: [start, end, status, dictionary form, ruby, related card].
 * Punctuation is left out.
 */
export function annotateLines(matcher, lines, dictionary = null) {
  const result = [], named = dictionary ? speakers(lines, dictionary) : [];
  for (let from = 0; from < lines.length; from += PASSAGE) {
    const passage = lines.slice(from, from + PASSAGE), names = matcher.namesIn(passage.map(line => line[0]));
    for (const name of named) if (!matcher.cards.has(name)) names.add(name);
    for (const [text, official] of passage) {
      let words = matcher.annotate(text, names).filter(word => word.token.pos1 !== '補助記号' && word.token.pos1 !== '記号');
      if (dictionary) words = joinEndings(words, text, dictionary);
      result.push(words.map(word => {
        if (word.status === 'unknown' && isGrunt(word, text.slice(word.start, word.end))) word.status = null;
        const form = word.key?.[1] ?? word.token.orthBase ?? word.token.surface;
        const item = [word.start, word.end, STATUS[word.status ?? 'neutral'], form, ruby(word, text, official, dictionary)];
        if (word.card) item.push(word.card);
        return item;
      }));
    }
  }
  return result;
}

/** Dictionary results for the word that starts at an offset of a line. */
export function lookupAt(tagger, dictionary, text, start) {
  const tokens = tagger.parse(text), index = tokens.findIndex(token => token.end > start);
  if (index < 0) return null;
  const token = tokens[index];
  return { results: dictionary.lookup(tokens, index), accent: token.accent, reading: usualReading(token), base: token.orthBase ?? token.surface };
}

/** A short meaning for each form, for word lists. */
export function glosses(tagger, dictionary, forms) {
  return forms.map(form => {
    const tokens = tagger.parse(form), result = tokens.length ? dictionary.lookup(tokens, 0).find(r => r.length === tokens.length) : null;
    const entry = result?.entries[0] ?? dictionary.find(form)[0];
    return entry ? [entry.r[0][0], entry.s[0].g.slice(0, 3).join(', '), entry.f ?? 0] : null;
  });
}
