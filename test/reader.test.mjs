// Matching, readings and lookups on a small deck; parity.test.mjs covers the rules in depth.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPack, loadTagger } from './helpers.mjs';
import { cleanWord, noteWords } from '../src/engine/anki.js';
import { Dictionary } from '../src/engine/dictionary.js';
import { furigana } from '../src/engine/kana.js';
import { Matcher } from '../src/engine/matcher.js';
import { annotateLines, lookupAt, STATUS } from '../src/engine/reader.js';

const tagger = loadTagger(), dictionary = new Dictionary(loadPack('jmdict.bin'));
const names = Object.fromEntries(Object.entries(STATUS).map(([name, code]) => [code, name]));
const read = (text, deck, ruby) => annotateLines(new Matcher(tagger, { known: [], learning: [], new: [], ...deck }), [[text, ruby]], dictionary)[0];
const states = (text, deck) => read(text, deck).filter(word => word[2]).map(([start, end, status, form]) => `${text.slice(start, end)} ${names[status]} ${form}`);
const ruby = (text, deck = {}, official) => read(text, deck, official).map(word => word[4] ? word[4].map(([base, reading]) => reading ? `${base}(${reading})` : base).join('') : text.slice(word[0], word[1])).join('');

test('inflected words and expressions take the state of their card', () => {
  assert.deepEqual(states('約束を破ってしまった', { known: ['約束'], learning: ['破る'] }), ['約束 known 約束', '破ってしまった learning 破る']);
  assert.deepEqual(states('手を貸してくれなかった', { new: ['手を貸す'] }), ['手を貸してくれなかった new 手を貸す']);
  assert.deepEqual(states('お前が逃亡した', {}), ['お前 unknown お前', '逃亡 unknown 逃亡', 'した unknown する']);
});

test('the best of several cards counts, and a shared word is only related', () => {
  assert.deepEqual(states('魔王', { new: ['魔王'], known: ['魔王'] }), ['魔王 known 魔王']);
  assert.match(states('代金', { known: ['バス代'] })[0], /^代金 (?:unknown|related)/);
});

test('readings', () => {
  assert.equal(ruby('お父さんはこの前引っ越した', { known: ['この前', 'お父さん'] }), 'お父(とう)さんはこの前(まえ)引(ひ)っ越(こ)した');
  assert.equal(ruby('私は明日'), '私(わたし)は明日(あした)');
  assert.equal(ruby('（竜二）来い', {}, [[1, 3, 'りゅうじ']]), '竜二(りゅうじ)来(こ)い');
  assert.deepEqual(furigana('食べ物', 'たべもの'), [['食', 'た'], ['べ'], ['物', 'もの']]);
});

test('lookups put the longest expression first and the inflected verb by its dictionary form', () => {
  const forms = (text, start = 0) => lookupAt(tagger, dictionary, text, start).results.map(result => result.form);
  assert.equal(forms('気にしないで')[0], '気にしないで');
  assert.equal(forms('ご飯を食べちゃった', 3)[0], '食べる');
  assert.equal(lookupAt(tagger, dictionary, '私は', 0).results[0].entries[0].r[0][0], 'わたし');
});

test('words are read from Anki fields', () => {
  assert.equal(cleanWord('<b>家賃</b>[2]'), '家賃');
  assert.equal(cleanWord(' 持[も]つ&nbsp;'), '持つ');
  assert.equal(cleanWord('（カレンダーが）掛かる'), '掛かる');
  const settings = { wordFields: { Jlab: 'Lemmas', Tango: 'Expression' }, wordListFields: ['Lemmas'], wordCardsOnly: ['Tango'] };
  const note = (modelName, name, value) => noteWords({ modelName, fields: { [name]: { value } } }, settings);
  assert.deepEqual(note('Jlab', 'Lemmas', '猫 が 好き'), ['猫', 'が', '好き']);
  assert.deepEqual(note('Tango', 'Expression', '猫が 好きだ'), []);
  assert.deepEqual(note('Other', 'Expression', '猫'), []);
});

test('a word taken apart to its endings is one word', () => {
  assert.deepEqual(states('女子大生？', { known: ['女子'], new: ['生'] }), ['女子大生 unknown 女子大生']);
  assert.equal(ruby('女子大生'), '女子(じょし)大(だい)生(せい)');
  assert.deepEqual(states('会社員', { known: ['会社'] })[0], '会社 known 会社');
});

test('grunts are not words to learn, short words are', () => {
  for (const text of ['えっ', 'うっ！', 'ふっ', 'あっ', 'ヘヘ…', 'ねっ ねっ？']) assert.deepEqual(states(text, {}), [], text);
  assert.deepEqual(states('ここ', {}), ['ここ unknown ここ']);
  assert.deepEqual(states('うわっ！', {}), ['うわっ unknown うわっ']);
  assert.deepEqual(states('えっ', { known: ['えっ'] }), ['えっ known えっ']);
});

test('who speaks is a name, unless it is a word', () => {
  const lines = [['（新一）あの… ごめん！'], ['新一 どこ？'], ['（不良）マジ？']];
  const [first, second, third] = annotateLines(new Matcher(tagger, { known: [], learning: [], new: [] }), lines, dictionary);
  const word = (line, words, form) => words.find(([start, end]) => line[0].slice(start, end) === form);
  assert.equal(word(lines[0], first, '新一')?.[2], STATUS.neutral);
  assert.equal(word(lines[1], second, '新一')?.[2], STATUS.neutral);
  assert.equal(word(lines[2], third, '不良')?.[2], STATUS.unknown);
});

test('verbs JMdict only has in parts', () => {
  const first = text => lookupAt(tagger, dictionary, text, 0).results[0];
  const strike = first('殴り返せないのか');
  assert.equal(strike.form, '殴り返す');
  assert.deepEqual(strike.entries[0].r, [['なぐりかえす']]);
  assert.match(strike.entries[0].s[0].g[0], /^殴る: to strike/);
  assert.match(strike.entries[0].s[1].g[0], /^返す: to do \.\.\. back/);
  assert.equal(first('取り戻しに').form, '取り戻す');
  assert.equal(first('見つけ出せる').form, '見つけ出す');
  assert.ok(!first('言い返せない').entries[0].parts, 'an entry of its own is preferred');
});
