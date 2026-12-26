import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeMp3 } from '../src/engine/media.js';
import { fill, noteValues, sentenceFurigana, uses } from '../src/engine/note.js';

const text = '心から訴えれば\n分かる<か>。';
const words = [[0, 1, 1, '心', [['心', 'こころ']]], [1, 3, 0, 'から', 0], [3, 7, 1, '訴える', [['訴', 'うった'], ['えれば']]], [8, 11, 4, '分かる', [['分', 'わ'], ['かる']]]];

test('furigana as Anki reads it, with the word in bold', () => {
  assert.equal(sentenceFurigana(text, words, words[2]), '心[こころ]から<b> 訴[うった]えれば</b><br> 分[わ]かる&lt;か&gt;。');
});

test('a note from the field templates', () => {
  const entry = { s: [{ g: ['to sue', 'to appeal'] }, { g: ['a < b'] }], f: 2741 };
  const values = noteValues({ form: '訴える', reading: 'うったえる', entry, text, words, word: words[2], translation: 'If I\nappeal' }, { title: 'A & B', url: 'https://x/?a=1&b=2' });
  const fields = { Word: '{word}', Meaning: '{meaning}', Line: '{sentence}', English: '{translation}', Rank: '{frequency}', From: '<a href="{url}">{title}</a>', Sound: '{audio}' };
  assert.deepEqual(fill(fields, values), {
    Word: '訴える', Meaning: '<ol><li>to sue; to appeal</li><li>a &lt; b</li></ol>', Line: '心から<b>訴えれば</b><br>分かる&lt;か&gt;。',
    English: 'If I<br>appeal', Rank: '2741', From: '<a href="https://x/?a=1&amp;b=2">A &amp; B</a>', Sound: '',
  });
  assert.ok(uses(fields, 'audio') && !uses(fields, 'picture'));
});

test('a word without an entry still makes a note', () => {
  const values = noteValues({ form: '太一', reading: 'たいち', entry: { s: [] }, text: '太一だ', words: [], word: [0, 2] }, { title: '', url: '' });
  assert.equal(values.meaning, '');
  assert.equal(values.frequency, '');
});

test('sound becomes an MP3, and silence nothing', () => {
  const sound = encodeMp3(Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i / 20) * 0.1));
  assert.equal(sound[0], 0xff);
  assert.ok(Math.abs(sound.length - 12000) < 1200, `${sound.length} bytes for a second at 96 kbit/s`);
  assert.equal(encodeMp3(new Float32Array(48000)), null);
});
