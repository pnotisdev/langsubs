import test from 'node:test';
import assert from 'node:assert/strict';
import { alignTranslation, parseSubtitles } from '../src/subs/parse.js';

test('YouTube automatic captions end when the next line starts', () => {
  const json = { events: [
    { tStartMs: 0, dDurationMs: 1367939, id: 1 },
    { tStartMs: 880, dDurationMs: 6000, segs: [{ utf8: 'ハロー' }, { utf8: 'YouTube。', tOffsetMs: 520 }] },
    { tStartMs: 5349, aAppend: 1, segs: [{ utf8: '\n' }] },
    { tStartMs: 5359, dDurationMs: 2000, segs: [{ utf8: '\u200b黒歴史か?' }] }] };
  assert.deepEqual(parseSubtitles(JSON.stringify(json), true), [
    { start: 880, end: 5359, text: 'ハローYouTube。' }, { start: 5359, end: 7359, text: '黒歴史か?' }]);
});

test('WebVTT with positions, ruby and entities', () => {
  const vtt = 'WEBVTT\n\nNOTE x\n\n1\n00:00:01.500 --> 00:00:03.000 position:50%\n<c.japanese>（<ruby>竜二<rt>りゅうじ</rt></ruby>）\nA &amp; B</c>\n\n00:03.000 --> 00:04.000\n次';
  assert.deepEqual(parseSubtitles(vtt), [
    { start: 1500, end: 3000, text: '（竜二）\nA & B', ruby: [[1, 3, 'りゅうじ']] }, { start: 3000, end: 4000, text: '次' }]);
});

test('Netflix IMSC 1.1 with ticks, ruby styles and regions', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" xmlns:tts="http://www.w3.org/ns/ttml#styling" ttp:tickRate="10000000" xml:lang="ja">
<head><styling><style xml:id="s1" tts:ruby="container"/><style xml:id="s2" tts:ruby="base"/><style xml:id="s3" tts:ruby="text" tts:rubyPosition="before"/></styling>
<layout><region xml:id="low" tts:origin="10% 80%"/><region xml:id="high" tts:origin="10% 70%"/></layout></head>
<body><div>
<p begin="20000000t" end="35000000t" region="low"><span>下の行</span></p>
<p begin="20000000t" end="35000000t" region="high">（<span style="s1"><span style="s2">竜二</span><span style="s3">りゅうじ</span></span>）<br/>おい</p>
<p begin="00:00:04.000" end="00:00:05.000">終わり &amp; 完</p>
</div></body></tt>`;
  assert.deepEqual(parseSubtitles(xml), [
    { start: 2000, end: 3500, text: '（竜二）\nおい\n下の行', ruby: [[1, 3, 'りゅうじ']] }, { start: 4000, end: 5000, text: '終わり & 完' }]);
});

test('each translation goes to the line it overlaps most', () => {
  const lines = [[0, 1000], [1000, 2000], [5000, 6000]].map(([start, end]) => ({ start, end, text: '' }));
  const english = [[0, 900, 'a'], [800, 2000, 'b\nc'], [3000, 4000, 'nothing'], [5100, 5500, 'd'], [5500, 6000, 'e']].map(([start, end, text]) => ({ start, end, text }));
  assert.deepEqual(alignTranslation(lines, english), ['a', 'b c', 'd e']);
});
