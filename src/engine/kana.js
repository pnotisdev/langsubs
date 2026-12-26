export const KANJI = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}々〆]/u;
export const KANA_ONLY = /^[\u3040-\u30ff]+$/;
export const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff々〆]/;

export const hiragana = value => value.replace(/[\u30a1-\u30f6]/g, char => String.fromCharCode(char.charCodeAt(0) - 0x60));

const RUN = /[\u3040-\u30ff]+|[^\u3040-\u30ff]+/g;
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Splits a written word and its reading into [text, reading?] pieces, with readings only over kanji:
 * 引っ越し, ひっこし → [引, ひ] [っ] [越, こ] [し].
 */
export function furigana(surface, reading) {
  if (!reading || !KANJI.test(surface)) return [[surface]];
  const kana = hiragana(reading), runs = surface.match(RUN);
  const pattern = runs.map(run => KANA_ONLY.test(run) ? `(${escape(hiragana(run))})` : '(.+?)').join('');
  const match = new RegExp(`^${pattern}$`).exec(kana);
  if (!match) return [[surface, kana]];
  return runs.map((run, i) => KANA_ONLY.test(run) ? [run] : [run, match[i + 1]]);
}

// UniDic gives these the formal reading; in speech, and in JMdict's first entry, it is the other.
const USUAL = { 私: 'わたし', 日本: 'にほん', 明日: 'あした', 昨日: 'きのう', 今日: 'きょう' };

/** The reading of a token's dictionary form. */
export const usualReading = token => USUAL[token.surface] ?? (token.lForm ? hiragana(token.lForm) : null);
/** The reading of a token as written. */
export const surfaceReading = token => USUAL[token.surface] ?? (token.kana ? hiragana(token.kana) : null);
