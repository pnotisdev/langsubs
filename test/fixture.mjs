// Made-up subtitles for browser tests: Japanese lines and a translation with different line breaks.
const LINES = [
  ['この前、校庭から\nバカでかい声出してたの、お前だろ？', 'That was you yelling in the schoolyard the other day, right?'],
  ['気にしないで。俺は大丈夫だから。', "Don't worry about it. I'm fine."],
  ['竜二さん、一緒に宿題をやりませんか？', 'Ryuji, want to do the homework together?'],
  ['引っ越しの準備はもう終わったの？', 'Are you done getting ready to move?'],
  ['いや、まだ荷物が山ほど残ってるんだ。', "No, there's still a mountain of stuff left."],
  ['仕方ないなあ。手を貸してあげるよ。', "Can't be helped. I'll lend you a hand."],
  ['彼女は約束を破って、逃亡してしまった。', 'She broke her promise and ran away.'],
  ['そんな馬鹿な！証拠はどこにある？', "That's ridiculous! Where's the proof?"],
  ['魔王の城まで、あと三日はかかるそうだ。', "They say it's three more days to the demon king's castle."],
  ['腹が減っては戦はできぬ、って言うだろ。', "You can't fight on an empty stomach, as they say."],
];
export function fixture(count = 400) {
  return Array.from({ length: count }, (_, i) => ({ start: 1000 + i * 3000, end: 3700 + i * 3000, ja: LINES[i % LINES.length][0], en: LINES[i % LINES.length][1] }));
}
export const json3 = (lines, key) => JSON.stringify({ events: lines.map(line => ({ tStartMs: line.start, dDurationMs: line.end - line.start, segs: [{ utf8: line[key] }] })) });
export const imsc = (lines, key) => `<?xml version="1.0" encoding="UTF-8"?><tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" xmlns:tts="http://www.w3.org/ns/ttml#styling" ttp:tickRate="10000000"><head><styling><style xml:id="s1" tts:ruby="container"/><style xml:id="s2" tts:ruby="base"/><style xml:id="s3" tts:ruby="text"/></styling></head><body><div>${lines.map(line =>
  `<p begin="${line.start * 10000}t" end="${line.end * 10000}t">${line[key].replace(/&/g, '&amp;').replace(/\n/g, '<br/>').replace('竜二', '<span style="s1"><span style="s2">竜二</span><span style="s3">りゅうじ</span></span>')}</p>`).join('\n')}</div></body></tt>`;
