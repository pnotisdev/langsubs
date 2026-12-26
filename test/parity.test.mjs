// The tokenizer against MeCab, and the matcher against Hondana, on the lines make-reference.py saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadTagger, here } from './helpers.mjs';
import { Matcher, STATUSES } from '../src/engine/matcher.js';

const FEATURES = ['pos1', 'pos2', 'pos3', 'pos4', 'cType', 'cForm', 'lForm', 'lemma', 'orthBase', 'kana'];
const reference = here('reference/lines.jsonl');
const skip = fs.existsSync(reference) ? false : 'no reference: run test/make-reference.py';
const lines = skip ? [] : fs.readFileSync(reference, 'utf8').trim().split('\n').map(line => JSON.parse(line));

function report(differences, total) {
  assert.equal(differences.length, 0, `${differences.length} of ${total} lines differ:\n${differences.slice(0, 12).join('\n')}`);
}

test('tokens match MeCab', { skip }, () => {
  const tagger = loadTagger(), differences = [];
  for (const [text, expected] of lines) {
    const tokens = tagger.parse(text);
    const a = expected.map(([surface, ...features]) => [surface, ...features.map(value => value === '*' ? null : value)].join(' '));
    const b = tokens.map(token => [token.surface, ...FEATURES.map(name => token[name])].join(' '));
    if (a.join('\n') !== b.join('\n')) differences.push(`${text}\n  MeCab ${a.filter(x => !b.includes(x)).join(' | ')}\n  here  ${b.filter(x => !a.includes(x)).join(' | ')}`);
  }
  report(differences, lines.length);
});

test('word states match Hondana', { skip }, () => {
  const matcher = new Matcher(loadTagger(), JSON.parse(fs.readFileSync(here('reference/words.json'), 'utf8')));
  const code = { unknown: 0, new: 1, learning: 2, known: 3, related: 4 }, differences = [];
  assert.deepEqual(STATUSES.map(status => code[status]), [1, 2, 3]);
  const show = pieces => pieces.map(piece => piece.length > 1 ? `[${piece.join(' ')}]` : piece[0]).join('');
  for (const [text, , expected] of lines) {
    const pieces = [];
    let cursor = 0;
    for (const word of matcher.annotate(text)) {
      if (word.status === null) continue;
      if (cursor < word.start) pieces.push([text.slice(cursor, word.start)]);
      pieces.push([text.slice(word.start, word.end), code[word.status], word.key[0], ...(word.card ? [word.card] : [])]);
      cursor = word.end;
    }
    if (cursor < text.length) pieces.push([text.slice(cursor)]);
    if (show(pieces) !== show(expected)) differences.push(`Hondana ${show(expected)}\nhere    ${show(pieces)}`);
  }
  report(differences, lines.length);
});
