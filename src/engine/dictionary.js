// JMdict lookups on the packed file: a hash table search, then only the entries found are decoded.
import { hash32 } from './hash.js';
import { hiragana, KANA_ONLY, KANJI, usualReading } from './kana.js';

const decoder = new TextDecoder();
const MAX_TOKENS = 8;
const INFLECTED = new Set(['動詞', '形容詞', '助動詞']);
const isVerb = sense => sense.p.some(pos => /^v[1-9kzs]/.test(pos));
// The ending of a verb's stem → of its dictionary form: 殴り → 殴る. Ichidan stems take る.
const GODAN = { い: 'う', き: 'く', ぎ: 'ぐ', し: 'す', ち: 'つ', に: 'ぬ', び: 'ぶ', み: 'む', り: 'る' };
const AFTER_STEM = /after (?:the )?-?masu stem/i;

export class Dictionary {
  constructor(pack) {
    Object.assign(this, pack);
    this.known = new Map();
  }

  /** How JMdict reads a word written with kanji, most frequent first; [] when it lacks the word. */
  readings(form) {
    let readings = this.known.get(form);
    if (!readings) {
      const entries = this.find(form).filter(entry => entry.k.some(k => k[0] === form)).sort((a, b) => (a.f ?? 1e9) - (b.f ?? 1e9));
      readings = entries.flatMap(entry => entry.r.filter(([, , only]) => !only || only.includes(form)).map(r => hiragana(r[0])));
      this.known.set(form, readings);
    }
    return readings;
  }

  /** Entries spelled or read exactly as form. */
  find(form) {
    const { hashes, ids } = this, hash = hash32(form), entries = [];
    let low = 0, high = hashes.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (hashes[middle] < hash) low = middle + 1; else high = middle;
    }
    for (; hashes[low] === hash; low++) {
      const id = ids[low], entry = JSON.parse(decoder.decode(this.bytes.subarray(this.offsets[id], this.offsets[id + 1])));
      if (entry.k.some(k => k[0] === form) || entry.r.some(r => r[0] === form || hiragana(r[0]) === form)) entries.push({ id, ...entry });
    }
    return entries;
  }

  /** The verb a stem belongs to: 取り戻し → 取り戻す. */
  verbOf(stem) {
    for (const form of [GODAN[stem.at(-1)] && stem.slice(0, -1) + GODAN[stem.at(-1)], `${stem}る`]) {
      const entry = form && this.find(form).filter(entry => isVerb(entry.s[0]) && entry.k.concat(entry.r).some(k => k[0] === form)).sort((a, b) => (a.f ?? 1e9) - (b.f ?? 1e9))[0];
      if (entry) return { form, entry };
    }
    return null;
  }

  /**
   * An entry for a verb made of two that JMdict only has apart: 殴り返す from 殴る and 返す. What the
   * second means after another verb ("to do in return") comes first.
   */
  compoundVerb(form, reading) {
    for (let i = form.length - 2; i > 0; i--) {
      const tail = form.slice(i), first = this.verbOf(form.slice(0, i));
      if (!first || !(KANJI.test(tail[0]) || tail.length > 2)) continue;
      const second = this.find(tail).filter(entry => entry.s.some(isVerb) && entry.r.some(r => reading.endsWith(hiragana(r[0])))).sort((a, b) => (a.f ?? 1e9) - (b.f ?? 1e9))[0];
      if (!second) continue;
      const senses = (entry, word, count) => entry.s.slice(0, count).map(sense => ({ ...sense, g: [`${word}: ${sense.g[0]}`, ...sense.g.slice(1, 4)] }));
      const suffix = second.s.filter(sense => AFTER_STEM.test(sense.i ?? '') || sense.p.includes('aux-v'));
      return { id: `${first.entry.id}+${second.id}`, k: [[form]], r: [[reading]], s: [...senses(first.entry, first.form, 1), ...senses({ s: suffix.length ? suffix : second.s }, tail, 2)], parts: true };
    }
    return null;
  }

  /**
   * What the word at tokens[index] can be, longest match first: expressions that start there, then
   * the word itself. Each result is {form, length (in tokens), entries}.
   */
  lookup(tokens, index) {
    const results = [], seen = new Set();
    let stem = '';
    const spans = [];
    for (let j = index; j < Math.min(index + MAX_TOKENS, tokens.length); j++) {
      const token = tokens[j];
      if (j > index && token.pos1 === '補助記号') break;
      const written = stem + token.surface, base = stem + (token.orthBase ?? token.surface);
      const forms = new Set(INFLECTED.has(token.pos1) ? [base, written] : [written, base]);
      // 見つけ出せる is "can 見つけ出す".
      if (j > index && token.pos1 === '動詞' && token.lemma && token.lemma[0] === token.surface[0]) forms.add(stem + token.lemma);
      stem += token.surface;
      spans.push([j - index + 1, forms, token]);
    }
    for (const [length, forms, token] of spans.reverse()) {
      for (const form of forms) {
        let entries = this.find(form).filter(entry => !seen.has(entry.id));
        if (!entries.length) continue;
        const kana = KANA_ONLY.test(form);
        // A run of kana particles is no evidence for an unrelated noun (そうか isn't 草花).
        if (length > 1 && kana) entries = entries.filter(entry => !entry.k.length || entry.s.some(sense => sense.t?.includes('uk') || sense.p.some(pos => pos === 'exp' || pos[0] === 'v')));
        const reading = length === 1 ? usualReading(token) ?? '' : hiragana(tokens.slice(index, index + length).map(t => t.kana ?? t.surface).join(''));
        const score = entry => {
          const usuallyKana = entry.s[0].t?.includes('uk');
          return (entry.r.some(r => hiragana(r[0]) === reading) ? 0 : 4)
            + (kana && entry.k.length && !usuallyKana ? 2 : 0) + (entry.k.some(k => k[0] === form && k[1]) ? 1 : 0)
            + (matchesPos(entry, token) ? 0 : 3) - (entry.c ? 1 : 0) + Math.min(entry.f ?? 1e5, 1e5) / 1e5;
        };
        entries = entries.map(entry => [score(entry), entry]).sort((a, b) => a[0] - b[0]).map(([, entry]) => entry);
        for (const entry of entries) seen.add(entry.id);
        if (entries.length) results.push({ form, length, entries: entries.slice(0, 6) });
      }
    }
    // UniDic's lemma catches spellings JMdict lacks.
    const lemma = tokens[index].lemma?.split('-')[0];
    if (lemma && !results.some(result => result.length === 1)) {
      const entries = this.find(lemma);
      if (entries.length) results.push({ form: lemma, length: 1, entries: entries.slice(0, 6) });
    }
    if (!results.length) {
      const token = tokens[index], base = token.orthBase ?? token.surface, reading = usualReading(token) ?? '';
      const compound = token.pos1 === '動詞' && this.compoundVerb(lemma && lemma[0] === base[0] ? lemma : base, reading);
      const verb = token.pos1 === '名詞' && KANJI.test(base) && !KANJI.test(base.at(-1)) && this.verbOf(base);
      if (compound) results.push({ form: compound.k[0][0], length: 1, entries: [compound] });
      else if (verb) results.push({ form: verb.form, length: 1, entries: [verb.entry] });
    }
    return results;
  }
}

const JMDICT_POS = [
  ['動詞', /^v/], ['形容詞', /^(?:adj-i|adj-ix|aux-adj)$/], ['助詞', /^(?:prt|conj|suf)$/], ['助動詞', /^(?:aux|cop)/],
  ['副詞', /^adv/], ['接続詞', /^conj$/], ['感動詞', /^int$/], ['連体詞', /^adj-(?:pn|f)$/], ['代名詞', /^pn$/],
  ['形状詞', /^adj-(?:na|no|t)$/], ['名詞', /^(?:n|adj-no|vs|num|ctr)/], ['接尾辞', /^(?:suf|n-suf|ctr)$/], ['接頭辞', /^(?:pref|n-pref)$/],
];

function matchesPos(entry, token) {
  const rule = JMDICT_POS.find(([name]) => name === token.pos1)?.[1];
  return !rule || entry.s.some(sense => sense.p.some(pos => rule.test(pos)));
}
