// Which words of a text have an Anki card, and how well each is known.
//
// A port of Hondana's reader/known_words.py: the same rules and names, so the two agree about
// every word (test/parity.test.mjs compares them). Fix matching rules there and here together.

import { KANJI, KANA_ONLY, JAPANESE, hiragana } from './kana.js';

export const STATUSES = ['new', 'learning', 'known']; // worst first; a word takes the best status of its cards

const MERGE_LIMIT = 6; // tokens tried as one word when a card spells it that way (よろしくお願いします)
const SKIPPED_POS = new Set(['補助記号', '記号', '空白']);
const ALWAYS_KNOWN_POS = new Set(['助詞', '助動詞']);
const PREDICATES = new Set(['動詞', '形容詞']);
const TE_HELPERS = new Set(['いる', 'ある', 'おく', 'しまう', 'みる', 'くれる', 'もらう', 'くださる', 'あげる']);
const CONTRACTIONS = { てる: 'ている', でる: 'ている', ちゃう: 'てしまう', じゃう: 'てしまう', とく: 'ておく', どく: 'ておく' };
const KATAKANA = /^[ァ-ヺー]{2,}$/;
const KINSHIP = /^(?:ばあ|じい|かあ|とう|にい|ねえ)(?:ちゃん|さん)$/;
const SEPARATOR = '\u0000';

const translator = (from, to) => {
  const table = new Map([...from].map((char, i) => [char, [...to][i]]));
  return value => [...value].map(char => table.get(char) ?? char).join('');
};
// Voicing of the second word is common in compounds such as 流れ + 星 → ながれぼし.
const voiced = translator('かきくけこさしすせそたちつてとはひふへほ', 'がぎぐげござじずぜぞだぢづでどばびぶべぼ');
const godanStem = translator('うくぐすつぬぶむる', 'いきぎしちにびみり');
const GODAN_ENDING = new Set('うくぐすつぬぶむる');

const slot = (...parts) => parts.join(SEPARATOR);
const lemmaOf = token => (token.lemma || token.surface).split('-')[0]; // UniDic writes loanwords as "テレビ-television"
const isNumber = token => token.pos2 === '数詞' || /^\p{Nd}+$/u.test(token.surface);
const isCounter = token => token.pos1 === '接尾辞' || token.pos3 === '助数詞' || token.pos3 === '助数詞可能';

/** [lemma, base form, reading, always known]; null for punctuation, numbers and other scripts. */
function wordKey(token) {
  if (SKIPPED_POS.has(token.pos1) || token.pos2 === '数詞' || !JAPANESE.test(token.surface)) return null;
  let lemma = lemmaOf(token);
  // UniDic groups supporting a favourite (推す) with physically pushing (押す).
  if (token.orthBase === '推す' || token.orthBase === '推せる') lemma = '推す';
  return [lemma, token.orthBase || token.surface, hiragana(token.lForm || token.surface), ALWAYS_KNOWN_POS.has(token.pos1)];
}

/** Normalises noun spellings but preserves affixes and avoids merging predicates. */
function nominalPart(token) {
  if ((token.pos1 === '名詞' || token.pos1 === '代名詞') && token.lemma && token.pos2 !== '固有名詞') return slot(token.pos1, token.lemma.split('-')[0]);
  if (token.pos1 === '接頭辞' || token.pos1 === '接尾辞') return slot(token.pos1, token.surface);
  return null;
}

// Numeric normalisation is restricted to a leading quantity: a kanji such as 一 inside a word or a
// name isn't interchangeable with the digit 1.
const QUANTITY = /^([0-9０-９]+|[一二三四五六七八九十百千]+)([^0-9０-９一二三四五六七八九十百千].*)$/su;
const DIGITS = '〇一二三四五六七八九';
const UNITS = { 千: 1000, 百: 100, 十: 10 };

function quantityKey(form, last) {
  const match = QUANTITY.exec(form);
  if (!match) return null;
  let [, number, unit] = match;
  if (unit === last.surface && isCounter(last) && last.lemma) unit = last.lemma.split('-')[0];
  if (number.length > 8) return null;
  if (/^\p{Nd}+$/u.test(number)) return slot(Number(number.normalize('NFKC')), unit);
  let total = 0, digit = 0, previous = 10000;
  for (const char of number) {
    if (UNITS[char]) {
      if (UNITS[char] >= previous) return null;
      total += (digit || 1) * UNITS[char];
      digit = 0;
      previous = UNITS[char];
    } else if (digit) return null;
    else digit = DIGITS.indexOf(char);
  }
  return slot(total + digit, unit);
}

/** If two spellings compete for a fallback, require an exact match instead. */
function registerUnique(index, key, form) {
  index.set(key, !index.has(key) || sameForm(index.get(key), form) ? form : null);
}
const sameForm = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1]);
const addTo = (index, key, form) => { if (!index.has(key)) index.set(key, new Set()); index.get(key).add(form); };
const compoundReading = (reading, first, second) => reading === first + second || reading === first + voiced(second.slice(0, 1)) + second.slice(1);
const smallest = (values, ...keys) => [...values].reduce((best, value) => {
  for (const key of keys) {
    const a = key(value), b = key(best);
    if (a !== b) return a < b ? value : best;
  }
  return best;
});

/** Exclusive end of a predicate, stopping before a separately studied grammar pattern. */
function ending(tokens, start, expressions) {
  let i = start;
  for (; i < tokens.length; i++) {
    const token = tokens[i], prev = tokens[i - 1];
    if (expressions?.has(i)) break;
    const te = (prev.surface === 'て' || prev.surface === 'で') && prev.pos2 === '接続助詞';
    const connector = ((token.surface === 'て' || token.surface === 'で') && token.pos2 === '接続助詞')
      || (token.surface === 'ば' && (prev.cForm || '').startsWith('仮定形'));
    const helper = te && TE_HELPERS.has(token.orthBase);
    const negative = (token.orthBase === 'ない' || token.orthBase === 'ある')
      && (prev.pos1 === '形容詞' || prev.orthBase === 'たい' || prev.orthBase === 'だ');
    if (!(token.pos1 === '助動詞' || connector || helper || negative)) break;
  }
  return i;
}

// Passage-local evidence only. A given name can otherwise alternate between a proper noun and a
// common noun, or split into several words (文 + 作).
const INTRODUCED = /(?<![一-龯ァ-ヺー])([一-龯ァ-ヺー]{2,8})という、?(?:[一二三四五六七八九十0-9０-９]+(?:さい|歳)の)?(?:男|女)(?:の子|性|が|で|だ)/g;
const KATAKANA_NAME = /(?<![ァ-ヺー])([ァ-ヺー]{2,16})(?=さん|ちゃん|くん|君|様|さま|先生|は[一二三四五六七八九十0-9０-９]+(?:さい|歳))/g;
const FULL_NAME = /(?<![一-龯])((?:[一-龯]{3,5}(?![一-龯])|[一-龯]{2}[ぁ-ん]{2,3}?(?=は|が|さん)))/g;
const PLACE_NAME = /の国([ァ-ヺー]{2,16})(?=[とのにはが])/g;
const PET_NAME = /(?:ねこ|猫|いぬ|犬|ペット)を[「『]([ぁ-んァ-ヺー一-龯]{2,12})[」』]と(?:呼|よび|よん)/g;
const SPEAKER = /(?<![一-龯])([一-龯]{2,3})(?:は|が|も)、?(?:言った|答えた|さけんだ|聞いた)/g;
const PAIR = /(?<![一-龯])([一-龯]{2,3})と([ァ-ヺー]{2,16})(?=[がはも])/g;
const PERSON_CONTEXT = /(?<![一-龯])([一-龯]{2,3})(?=(?:は|が)「|の顔|に電話|からのメッセージ|(?:は|が)声を)/g;
const found = (pattern, text) => Array.from(text.matchAll(pattern), match => match[1]);

// Common kana spellings that UniDic splits into unrelated words; only whole token pairs are repaired.
const SPLIT_WORDS = { わがはい: ['わが', '我が輩'], まおう: ['ま', '魔王'], まぞく: ['ま', '魔族'], まいかい: ['ま', '毎回'] };

const RESHI_BEFORE_NOUN = new Set(['だ', 'です', 'だっ', 'じゃ', 'で', 'な', 'みたい']);
const AFTER_MAOU = new Set(['は', 'が', 'の', 'を', 'さん', 'だ', 'から']);
const AFTER_STEM_NOUN = new Set(['を', 'が', 'の', 'は', 'ね', 'だ', 'です', '『']);

export class Matcher {
  /** saved: {known: [...], learning: [...], new: [...]}, the words of each status. */
  constructor(tagger, saved) {
    this.tagger = tagger;
    this.cards = new Map();
    this.grammar = new Set();
    for (const status of STATUSES) {
      for (const value of saved[status] ?? []) {
        for (const part of value.split(/[/／]/)) {
          const marked = /^[〜～~]/.test(part.trim());
          const form = part.trim().replace(/^[〜～~]+|[〜～~]+$/g, '');
          if (!form || !JAPANESE.test(form)) continue;
          this.cards.set(form, status);
          if (marked) this.grammar.add(form);
        }
      }
    }
    this.states = new Map(this.cards);
    this.kana = new Map();
    for (const status of STATUSES) for (const [form, s] of this.cards) if (s === status && KANA_ONLY.test(form)) this.kana.set(hiragana(form), status);
    for (const name of ['readings', 'predicates', 'nominals', 'nounReadings', 'mixed', 'verbStems', 'related', 'inferredParts', 'quantities', 'counters', 'cardReadings']) this[name] = new Map();
    this.inflections = new Set();
    this.nouns = new Set();
    for (const [form, status] of this.cards) this.indexCard(form, status);
  }

  rank(status) { return STATUSES.indexOf(status); }

  /** Keeps written forms separate from inferred aliases and ambiguous pronunciations. */
  indexCard(form, status) {
    const tokens = this.tagger.parse(form);
    if (!tokens.length) return;
    const reading = hiragana(tokens.map(t => t.kana || t.surface).join(''));
    this.cardReadings.set(form, reading);
    if (this.grammar.has(form)) return;
    // A standalone 推し card denotes the favourite, not every form of 推す.
    if (form === '推し') return;
    if (form.startsWith('ー') && form.length > 1) {
      this.counters.set(form.slice(1), form); // ー歳 means any age, whereas 21歳 is just one example.
      return;
    }
    const [first] = tokens, last = tokens[tokens.length - 1], single = tokens.length === 1;
    if (!single && isNumber(first)) {
      const quantity = quantityKey(form, last);
      if (quantity) registerUnique(this.quantities, quantity, form);
    }
    const key = wordKey(first), hasKanji = KANJI.test(form);
    if (single && first.pos1 === '動詞' && form === first.orthBase && hasKanji) {
      const kind = first.cType || '';
      if (kind.startsWith('五段')) registerUnique(this.verbStems, form.slice(0, -1) + godanStem(form.slice(-1)), [form, reading.slice(0, -1) + godanStem(reading.slice(-1))]);
      else if (kind.includes('一段') && form.endsWith('る')) registerUnique(this.verbStems, form.slice(0, -1), [form, reading.slice(0, -1)]);
    } else if (tokens.length === 2 && first.pos1 === '動詞' && last.surface === 'せる' && last.pos1 === '助動詞' && hasKanji) {
      // UniDic may split 知らせる as 知ら + せる even when 知らせ is a noun.
      registerUnique(this.verbStems, form.slice(0, -1), [form, reading.slice(0, -1)]);
    }
    if (single && first.pos2 === '普通名詞' && key) {
      this.nouns.add(form);
      if (hasKanji && first.kana) {
        // Spelling variants of the same lemma (晩御飯, 晩ご飯) agree.
        if (!this.nounReadings.has(reading)) this.nounReadings.set(reading, new Map());
        const options = this.nounReadings.get(reading), current = options.get(key[0]);
        options.set(key[0], current === undefined || form < current ? form : current);
      }
    }
    // Decks often store na-adjectives in their attributive form. Only strip a genuine copula,
    // never the final kana of a noun like 花.
    if (tokens.length === 2 && first.pos1 === '形状詞' && last.surface === 'な' && last.orthBase === 'だ') {
      if (!this.states.has(first.surface)) this.states.set(first.surface, status);
      registerUnique(this.readings, slot('形状詞', reading.slice(0, -1)), form);
    }
    // A conjugated card like 食べました also covers 食べる.
    const inflected = PREDICATES.has(first.pos1) && ending(tokens, 1) === tokens.length;
    if (key && !key[3] && (single || inflected)) {
      for (const alias of key.slice(0, 2)) {
        const current = this.states.get(alias);
        if (!current || this.rank(status) > this.rank(current)) this.states.set(alias, status);
      }
    }
    if (inflected && !single) {
      // Keep 食べました and 食べる under one dictionary entry, even with both cards.
      this.inflections.add(form);
      return;
    }
    // Match both 気が付いた and 気がついた without equating unrelated homophones.
    if (!single && PREDICATES.has(last.pos1)) registerUnique(this.predicates, slot(form.slice(0, -last.surface.length), last.lemma), form);
    this.indexComponents(form, tokens, reading);
    if (!hasKanji || tokens.some(t => !t.kana) || reading.length < 2) return;
    registerUnique(this.readings, slot(single ? first.pos1 : 'compound', reading), form);
  }

  standaloneNoun(form) {
    const tokens = this.tagger.parse(form);
    return tokens.length === 1 && !tokens[0].unknown && tokens[0].pos2 === '普通名詞' ? wordKey(tokens[0]) : null;
  }

  /** Checks the foreign spelling too: プロポーズ isn't プロ + ポーズ. */
  katakanaParts(form, lemma) {
    const source = lemma.includes('-') ? lemma.slice(lemma.indexOf('-') + 1) : '', result = [];
    if (!source || form.length < 5 || form.length > 16 || !KATAKANA.test(form)) return result;
    for (let cut = 2; cut < form.length - 1; cut++) {
      const parts = [form.slice(0, cut), form.slice(cut)].map(part => this.tagger.parse(part));
      if (parts.some(tokens => tokens.length !== 1 || tokens[0].unknown || tokens[0].pos2 !== '普通名詞')) continue;
      const spellings = parts.map(([t]) => (t.lemma || '').includes('-') ? t.lemma.slice(t.lemma.indexOf('-') + 1) : '');
      if (spellings.every(Boolean) && spellings.join('') === source) result.push(...parts.map(([t]) => wordKey(t)));
    }
    return result;
  }

  /** Separates evidence of a related card from a direct vocabulary match. */
  indexComponents(form, tokens, reading) {
    const [first] = tokens;
    if (tokens.length > 1) {
      const parts = tokens.map(nominalPart), nominal = parts.every(Boolean);
      if (nominal) {
        registerUnique(this.nominals, parts.join('\u0001'), form);
        // Replace just one written component with its card reading (きっさ店).
        tokens.forEach((t, i) => {
          if (isNumber(first) || !t.kana || !KANJI.test(t.surface)) return;
          const mixed = tokens.map((p, j) => i === j ? hiragana(p.kana) : p.surface).join('');
          if (KANJI.test(mixed)) registerUnique(this.mixed, mixed, form);
        });
      }
      // Require a dictionary word boundary. プリンター is not evidence for プリン.
      const phrase = nominal || tokens.some(t => PREDICATES.has(t.pos1));
      tokens.forEach((token, i) => {
        const counter = i > 0 && isNumber(tokens[i - 1]) && isCounter(token), suffix = token.pos1 === '接尾辞';
        if ((!phrase && !counter) || (suffix && (token.surface === '様' || token.surface === '達'))) return;
        if (!(PREDICATES.has(token.pos1) || token.pos1 === '名詞' || suffix) || token.pos2 === '固有名詞'
          || !(KANJI.test(token.surface) || KATAKANA.test(token.surface))) return;
        const key = wordKey(token);
        if (key && (key[2].length >= 2 || (suffix && token.pos3 === '一般'))) addTo(this.related, slot(key[0], key[2]), form);
      });
    } else if (first.pos2 === '普通名詞' && KATAKANA.test(form)) {
      for (const key of this.katakanaParts(form, first.lemma || '')) addTo(this.related, slot(key[0], key[2]), form);
    } else if (first.pos1 === '名詞' && first.pos2 !== '固有名詞' && [...form].length === 2 && [...form].every(char => KANJI.test(char))) {
      if (form.startsWith('一') && reading.startsWith('いっ') && reading.length >= 4) registerUnique(this.mixed, '一' + reading.slice(2), form);
      // Single-token compounds like 雪兎 need both the character and its reading.
      const chars = [...form];
      for (const index of [0, 1]) {
        const key = this.standaloneNoun(chars[index]);
        if (!key || key[2].length < 2 || key[2].length >= reading.length) continue;
        if (key[2].length === 2) {
          // Short matches require two compatible nouns, not just the same initial character and sound.
          const other = this.standaloneNoun(chars[1 - index]);
          if (!other || index !== 0 || !compoundReading(reading, key[2], other[2])) continue;
        }
        if (index === 0 ? reading.startsWith(key[2]) : reading.endsWith(key[2])) addTo(this.inferredParts, slot(key[0], key[2]), form);
      }
    }
  }

  // ---- lookups -------------------------------------------------------------------------------

  /** "known", "learning", "new" or null for a word key. */
  state([lemma, base, reading, alwaysKnown]) {
    if (alwaysKnown) return 'known';
    // A reading alone never makes a kanji word known.
    const candidates = [this.states.get(lemma), this.states.get(base), KANA_ONLY.test(base) ? this.kana.get(reading) : undefined];
    for (let i = STATUSES.length - 1; i >= 0; i--) if (candidates.includes(STATUSES[i])) return STATUSES[i];
    return null;
  }

  /** A compound can have two separately studied parts. Never credit the compound. */
  componentCards(lemma, reading) {
    if (lemma.length < 2 || lemma.length > 12 || !KANJI.test(lemma)) return null;
    if (lemma.startsWith('毎') && this.nouns.has(lemma.slice(1)) && reading === 'まい' + this.cardReadings.get(lemma.slice(1))) return lemma.slice(1);
    if (lemma.endsWith('っこ') && this.nouns.has(lemma.slice(0, -2)) && reading === this.cardReadings.get(lemma.slice(0, -2)) + 'っこ') return lemma.slice(0, -2);
    for (let cut = 1; cut < lemma.length; cut++) {
      const left = lemma.slice(0, cut), right = lemma.slice(cut);
      if (!this.nouns.has(right)) continue;
      if (!this.nouns.has(left)) {
        // The first half of 洗い場 is the continuative stem of 洗う.
        if (['場', '方', '物', '道', '所', '声'].includes(right)) {
          const verb = this.verbStems.get(left);
          if (verb && reading === verb[1] + this.cardReadings.get(right)) return `${verb[0]} + ${right}`;
        }
        continue;
      }
      if (compoundReading(reading, this.cardReadings.get(left), this.cardReadings.get(right))) return `${left} + ${right}`;
    }
    return null;
  }

  relatedCard(lemma, reading) {
    // Prefer actual token boundaries (バス + 代) over inferred ones (代 + 理).
    const key = slot(lemma, reading), candidates = this.related.get(key) ?? this.inferredParts.get(key);
    if (candidates) return smallest(candidates, form => -this.rank(this.cards.get(form)), form => form.length, form => form);
    // A nominal stem (知らせ) and its verb (知らせる) are related, not identical.
    const verb = this.verbStems.get(lemma);
    if (verb && verb[1] === reading) return verb[0];
    const last = lemma.slice(-1);
    if (GODAN_ENDING.has(last) && reading.endsWith(last)) {
      // A godan verb can have a separately studied noun in a longer expression (喋る → 喋り → お喋り).
      const forms = this.related.get(slot(lemma.slice(0, -1) + godanStem(last), reading.slice(0, -1) + godanStem(last)));
      if (forms) {
        const tokens = this.tagger.parse(lemma);
        if (tokens.length === 1 && (tokens[0].cType || '').startsWith('五段')) return smallest(forms, form => form.length, form => form);
      }
    }
    return this.componentCards(lemma, reading);
  }

  nounCard(reading) {
    const forms = this.nounReadings.get(reading);
    return forms?.size === 1 ? forms.values().next().value : null;
  }

  /** Recovers a kana noun split into pieces like はく + しゅ or だい + じん. */
  splitNounCard(tokens, start, end, reading) {
    if (reading.length < 4) return null;
    const card = this.nounCard(reading);
    if (!card) return null;
    const parts = tokens.slice(start, end), last = parts[parts.length - 1], [first] = parts;
    if ((start === 0 || tokens[start - 1].pos1 === '補助記号') && (
      (first.pos1 === '感動詞' && parts.slice(1).every(t => t.pos2 === '終助詞'))
      || (first.pos1 === '助詞' && last.pos1 === '副詞' && (end === tokens.length || tokens[end].pos1 === '助詞' || tokens[end].pos1 === '補助記号'))
      || (first.pos1 === '形状詞' && last.surface === 'ん'))) return card;
    if (parts.some(t => PREDICATES.has(t.pos1) || ALWAYS_KNOWN_POS.has(t.pos1)) || !parts.some(t => t.pos1 === '名詞')) return null;
    // Two independent deck words are stronger evidence than a guessed reading.
    if (parts.every(t => this.states.has(t.surface) || this.states.has(t.lemma))) return null;
    return card;
  }

  /** Longest contiguous card starting at token i, as [end, card]; its last token may be inflected. */
  expression(tokens, i) {
    const first = tokens[i];
    // The negative ん in ませんでした cannot start the explanatory んです.
    if (first.surface === 'ん' && first.pos1 === '助動詞') return null;
    // でした is part of the same polite negative, even if it has a card of its own.
    if (i && first.surface === 'でし' && tokens[i - 1].orthBase === 'ぬ') return null;
    const numeric = isNumber(first);
    if (numeric && i && isNumber(tokens[i - 1])) return null; // 二十 + 一週間 cannot use a card for just 一週間.
    const { cards, readings } = this;
    let match = null, stem = '', parts = '';
    for (let j = i; j < Math.min(i + MERGE_LIMIT, tokens.length); j++) {
      const token = tokens[j];
      if (SKIPPED_POS.has(token.pos1)) break;
      if (parts !== null) {
        const part = nominalPart(token);
        parts = part ? (parts ? parts + '\u0001' + part : part) : null;
      }
      const prefix = stem, base = prefix + (token.orthBase || token.surface);
      stem += token.surface;
      if (j === i) {
        if (ALWAYS_KNOWN_POS.has(token.pos1) && (this.grammar.has(base) || (base === 'らしい' && cards.has(base)))) match = [j + 1, base];
        else if (token.pos1 === '助動詞' && cards.has(CONTRACTIONS[base])) match = [j + 1, CONTRACTIONS[base]];
        continue;
      }
      let direct = null;
      for (const form of stem === base ? [stem] : [stem, base]) {
        let card = null;
        if (cards.has(form) && !this.inflections.has(form)) card = form;
        else if (this.mixed.has(form)) card = this.mixed.get(form);
        else if (first.surface === 'で' && first.pos2 === '接続助詞' && cards.has('て' + form.slice(1))) card = 'て' + form.slice(1);
        else if (KANA_ONLY.test(form)) {
          const kana = hiragana(form);
          card = readings.get(slot('compound', kana));
          if (!card && form === stem && KINSHIP.test(kana) && cards.has('お' + kana)) card = 'お' + kana;
          if (!card && form === stem) card = this.splitNounCard(tokens, i, j + 1, kana);
          // UniDic sometimes splits a noun after の or an adjective into final particles.
          if (!card && i && (tokens[i - 1].surface === 'の' || tokens[i - 1].pos1 === '形容詞')
            && tokens.slice(i, j + 1).every(t => t.pos2 === '終助詞')) card = readings.get(slot('名詞', kana));
        }
        if (card) { direct = card; break; }
      }
      if (direct) { match = [j + 1, direct]; continue; }
      if (numeric) {
        const quantity = quantityKey(stem, token);
        if (quantity) {
          let card = this.quantities.get(quantity);
          if (!card && isCounter(token) && tokens.slice(i, j).every(isNumber)) card = this.counters.get(quantity.split(SEPARATOR)[1]) || this.counters.get(token.surface);
          if (card) match = [j + 1, card];
        }
      }
      const nominal = parts && this.nominals.get(parts);
      if (nominal) match = [j + 1, nominal];
      if (!PREDICATES.has(token.pos1)) continue;
      let card = this.predicates.get(slot(prefix, token.lemma));
      // A spurious honorific can even change the first kana of the verb's dictionary form
      // (お + どり → とる). Preserve the written stem.
      if (!card && j === i + 1 && first.pos1 === '接頭辞' && KANA_ONLY.test(base)) {
        const verb = token.orthBase || token.surface;
        if (verb.length > 1 && token.surface.length > 1) card = readings.get(slot(token.pos1, hiragana(prefix + token.surface[0] + verb.slice(1))));
      }
      if (card) match = [j + 1, card];
    }
    return match;
  }

  /** Names a passage introduces, which have no card. */
  passageNames(texts) {
    const names = new Set(), speakers = new Set(), pairs = [];
    for (const text of texts) {
      // A name like 成美 in 成美の顔 can be analysed as a common noun. Require both a personal
      // context and an independent name reading.
      for (const candidate of found(PERSON_CONTEXT, text)) {
        const pair = this.tagger.parse(candidate + 'さん');
        if (pair.length === 2 && pair[0].surface === candidate && (pair[0].pos4 === '姓' || pair[0].pos4 === '名')) names.add(candidate);
      }
      for (const name of found(SPEAKER, text)) speakers.add(name);
      for (const match of text.matchAll(PAIR)) pairs.push([match[1], match[2]]);
      for (const pattern of [INTRODUCED, KATAKANA_NAME, PLACE_NAME]) for (const name of found(pattern, text)) names.add(name);
      for (const candidate of found(FULL_NAME, text)) {
        const pair = this.tagger.parse(candidate);
        if (pair.length === 2 && pair[0].pos4 === '姓' && pair[1].pos4 === '名') {
          names.add(pair[1].surface);
          if (KANA_ONLY.test(pair[1].surface)) names.add(pair[0].surface);
        }
      }
    }
    // A speaking subject coordinated with an established name (小夜とマメ).
    for (const [person, partner] of pairs) if (speakers.has(person) && names.has(partner)) names.add(person);
    // A card for the name still gets its own colour, even when UniDic splits it.
    for (const name of names) if (this.cards.has(name)) names.delete(name);
    return names;
  }

  petNames(text, names) {
    for (const name of found(PET_NAME, text)) if (!this.cards.has(name)) names.add(name);
  }

  passageTokens(run) {
    const tokens = this.tagger.parse(run), cuts = [];
    let offset = 0;
    for (let i = 0; i + 1 < tokens.length; i++) {
      const left = tokens[i], middle = tokens[i + 1], right = tokens[i + 2];
      offset += left.surface.length;
      if (left.pos2 === 'フィラー' && left.surface === 'ま' && middle.surface === 'どの') cuts.push(offset + 1);
      // 青 / いか / さ → 青い / かさ, with evidence for both words.
      else if (right && middle.surface.startsWith('い') && this.cards.has(left.surface + 'い') && KANJI.test(left.surface)
        && right.pos1 === '接尾辞' && this.nounCard(middle.surface.slice(1) + right.surface)) cuts.push(offset + 1);
    }
    if (!cuts.length) return tokens;
    // Retag the whole run with corrected boundaries, so the surrounding context still determines the readings.
    return this.tagger.parse([0, ...cuts].map((cut, i) => run.slice(cut, cuts[i])).join(' '));
  }

  /** A verb stem before a particle or copula can be a noun (ひっこしを). */
  nominalStemCard(tokens, i) {
    const token = tokens[i], after = tokens[i + 1];
    if (token.pos1 !== '動詞' || !KANA_ONLY.test(token.surface) || token.surface.length < 3 || !after) return null;
    if (!/^(?:連用形|未然形)/.test(token.cForm || '')) return null;
    if (after.pos1 !== '名詞' && !AFTER_STEM_NOUN.has(after.surface)) return null;
    return this.nounCard(hiragana(token.surface));
  }

  /**
   * The words of a text: {start, end, tokens, key, token}. key is null for what isn't counted
   * (names, numbers, punctuation). Unlike Hondana's spans(), nothing is left out, so that the
   * reader can look up every word.
   */
  spans(text, names = new Set()) {
    const { cards, readings } = this, result = [];
    const starts = new Set(Array.from(names, name => name[0]));
    for (const run of text.matchAll(/\S+/g)) {
      const tokens = this.passageTokens(run[0]), offsets = [run.index];
      for (const token of tokens) offsets.push(offsets[offsets.length - 1] + token.surface.length);
      const push = (from, to, key, token) => result.push({ start: offsets[from], end: offsets[to], tokens: tokens.slice(from, to), key, token });
      const expressions = new Map();
      if (cards.size) {
        for (let i = 0; i < tokens.length; i++) {
          const match = this.expression(tokens, i);
          if (match) expressions.set(i, match);
        }
      }
      for (let i = 0; i < tokens.length;) {
        const token = tokens[i], { surface } = token;
        if (starts.has(surface[0]) && (token.pos1 === '名詞' || token.pos1 === '接頭辞' || token.pos1 === '形状詞')) {
          // Require whole tokens, so 誠 doesn't swallow 誠実.
          let stop = 0;
          for (let j = i + 1; j <= Math.min(i + 4, tokens.length) && !stop; j++) if (names.has(text.slice(offsets[i], offsets[j]))) stop = j;
          if (stop && (!expressions.has(i) || expressions.get(i)[0] <= stop)) {
            push(i, stop, null, token);
            i = stop;
            continue;
          }
        }
        let key = wordKey(token), end = i + 1;
        const next = tokens[end], pair = next && surface + next.surface, before = i ? tokens[i - 1] : null;
        const isPair = (a, b) => next !== undefined && surface === a && next.surface === b;
        // 一つ + 部 is a tokenizer error in 一つぶ. Keep the number separate just as for 一粒,
        // unless the full phrase has a card.
        if (isNumber(token) && next?.surface === 'つ' && tokens[i + 2]?.surface === 'ぶ' && (!expressions.has(i) || expressions.get(i)[0] <= i + 2)) {
          push(i, i + 1, null, token);
          push(i + 1, i + 3, ['粒', 'つぶ', 'つぶ', false], tokens[i + 2]);
          i += 3;
          continue;
        }
        let noun;
        if (expressions.has(i)) {
          const [stop, form] = expressions.get(i);
          end = stop;
          key = [form, form, this.cardReadings.get(form) ?? form, false];
        } else if (surface === '推し' && (token.orthBase === '推す' || token.orthBase === '推する')
          && (!next || ['補助記号', '接尾辞', '名詞', '接頭辞'].includes(next.pos1)
            || (next.pos1 === '助詞' && !['て', 'ながら', 'つつ'].includes(next.surface)) || RESHI_BEFORE_NOUN.has(next.surface))) {
          push(i, end, ['推し', '推し', 'おし', false], token);
          i = end;
          continue;
        } else if (surface === 'まおう' && token.lemma === '仕舞う' && next && AFTER_MAOU.has(next.surface)) {
          // A noun in まおうの城, not a volitional form of 舞う or しまう.
          push(i, end, ['魔王', 'まおう', 'まおう', false], token);
          i = end;
          continue;
        } else if (isPair('かた', 'を') && /^[^。！？]{0,14}(?:たたい|たたく|叩|ふるわせ)/.test(text.slice(offsets[end + 1], offsets[end + 1] + 20))) {
          key = ['肩', 'かた', 'かた', false];
        } else if (isPair('とう', '台')) {
          end++;
          key = ['灯台', 'とう台', 'とうだい', false];
        } else if ((isPair('コマ', '：') || isPair('コマ', ':')) && (before?.surface === '（' || before?.surface === '(')) {
          key = ['齣', 'コマ', 'こま', false]; // manga panel caption, not a spinning top
        } else if (surface === 'さつ' && before && isNumber(before)) {
          key = ['冊', 'さつ', 'さつ', false];
        } else if (isPair('れい', 'じょう') && before?.surface === '悪役') {
          end++;
          key = ['令嬢', 'れいじょう', 'れいじょう', false];
        } else if ((noun = this.nominalStemCard(tokens, i))) {
          push(i, end, [noun, noun, this.cardReadings.get(noun), false], token);
          i = end;
          continue;
        } else if (pair && SPLIT_WORDS[pair]?.[0] === surface) {
          end++;
          key = [SPLIT_WORDS[pair][1], pair, pair, false];
        } else if ((isPair('スマート', 'フォン') || isPair('スマート', 'ホン')) && cards.has('スマホ')) {
          end++;
          key = ['スマホ', 'スマホ', 'すまほ', false];
        } else if (key && !key[3]) {
          const [lemma, base, reading] = key;
          const plural = reading === 'ら' && before?.pos1 === '代名詞';
          if (token.pos1 === '接尾辞' && (reading === 'たち' || reading === 'さま' || plural) && !cards.has(base) && !cards.has(lemma) && !cards.has(reading)) {
            key = [lemma, base, reading, true]; // Plural and honorific endings alone don't need a vocabulary card.
          } else if (KANA_ONLY.test(base) && !cards.has(base) && !cards.has(lemma)) {
            let form = readings.get(slot(token.pos1, hiragana(base)));
            // UniDic can interpret a spatial noun as a pronoun (紙のうらに).
            if (!form && token.pos1 === '代名詞' && lemma === base
              && (['の', 'その', 'この', 'あの'].includes(before?.surface) || next?.surface === 'の')) form = readings.get(slot('名詞', reading));
            if (form) key = [form, form, reading, false];
          }
        }
        if (key) {
          const pos = tokens[end - 1].pos1;
          if (PREDICATES.has(pos) || (expressions.has(i) && pos === '助動詞')) end = ending(tokens, end, expressions);
        }
        push(i, end, key, token);
        i = end;
      }
    }
    return result;
  }

  /**
   * The words of one line with their state: spans() plus
   * status: "known" | "learning" | "new" | "related" | "unknown", or null when not counted;
   * card: the related card, for "related".
   */
  annotate(text, names = this.namesIn([text])) {
    const words = this.spans(text, names);
    for (const word of words) {
      const { key, token } = word;
      word.status = null;
      if (!key || key[3]) continue;
      const state = this.state(key);
      if (state === null && token.pos2 === '固有名詞') continue;
      word.status = state ?? 'unknown';
      if (state === null && (word.card = this.relatedCard(key[0], key[2]))) word.status = 'related';
    }
    return words;
  }

  namesIn(texts) {
    const names = this.passageNames(texts);
    for (const text of texts) this.petNames(text, names);
    return names;
  }
}
