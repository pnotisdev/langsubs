// The built extension on a mock of Netflix: the same address, a playing video that is really protected
// (with Firefox's own Clear Key system in place of Widevine), and a player
// object of the shape Netflix's has. It covers our side only; Netflix itself needs a signed-in check.
//   node test/e2e-netflix.mjs [folder for screenshots]
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { launch, listen, tone, wait } from './browser.mjs';
import { fixture, imsc } from './fixture.mjs';
import { mockAnki } from './mock-anki.mjs';
import { here } from './helpers.mjs';

const lines = fixture(1500), keys = fs.readFileSync(here('media/protected.html'), 'utf8').match(/<script>(.*)<\/script>/s)[1];

function mockNetflix() {
  const track = (trackId, bcp47, displayName, extra = {}) => ({ trackId, bcp47, displayName, isNoneTrack: false, isForcedNarrative: false, isImageBased: false, rawTrackType: 'SUBTITLES', ...extra });
  const list = [track('none', null, 'Off', { isNoneTrack: true }), track('T:ja-forced', 'ja', 'Japanese', { isForcedNarrative: true }), track('T:ja-cc', 'ja', 'Japanese', { rawTrackType: 'CLOSEDCAPTIONS' }), track('T:ja', 'ja', 'Japanese'), track('T:en', 'en', 'English')];
  const loaded = { a: { b: [{ type: 'timedtext', trackId: 'T:en', urls: [{ url: 'https://www.netflix.com/mock/en' }] }] } };
  let selected = list[4];
  window.selections = [];
  window.seeks = [];
  const player = {
    getMovieId: () => 81234567, getTimedTextTrackList: () => list, getTimedTextTrack: () => selected,
    async setTimedTextTrack(next) {
      window.selections.push(next.trackId);
      selected = next;
      setTimeout(() => { if (next.trackId.startsWith('T:ja')) loaded.a.b.push({ type: 'timedtext', trackId: next.trackId, urls: [{ url: 'https://www.netflix.com/mock/ja' }] }); }, 300);
    },
    seek(ms) { window.seeks.push(ms); document.querySelector('video').currentTime = ms / 1000; },
  };
  loaded.a.self = loaded; // the real state has cycles too
  window.netflix = { appContext: { state: { playerApp: {
    getAPI: () => ({ videoPlayer: { getAllPlayerSessionIds: () => ['watch-1'], getVideoPlayerBySessionId: () => player } }),
    getState: () => ({ videoPlayer: { cadmiumPlayerRepository: { playersById: { 'watch-1': loaded } } } }),
  } } } };
}

const html = `<!doctype html><title>Netflix</title><style nonce="mock">body{margin:0;background:#000}.watch-video,.watch-video--player-view{position:relative;width:100%;height:100vh}video{width:100%;height:100%}.player{position:absolute;inset:0;width:100%;height:100%}.controls{position:absolute;left:0;right:0;bottom:0;height:12px;background:#444;pointer-events:none}</style>
<script>(${mockNetflix})();${keys.replace("fetch(name", "fetch('/mock/video/'+name")}</script><div id="appMountPoint"><div class="watch-video"><div class="watch-video--player-view"><div class="player passive" data-uia="player"><video></video><div class="player-timedtext">native</div></div><div class="controls"></div></div></div></div><script>start('protected');let resting;addEventListener('mousemove',()=>{const p=document.querySelector('[data-uia=player]');p.className='player active';clearTimeout(resting);resting=setTimeout(()=>{p.className='player passive'},1000)})</script>`;

const shots = process.argv[2], problems = [], anki = await mockAnki(), { browser, inside, close } = await launch();
try {
  await inside(url => browser.storage.local.set({ settings: { anki: { url, wordFields: { Lapis: 'Expression' } } } }), anki.url);
  const page = await browser.newPage();
  listen(page, (...message) => { problems.push(message.join(' ')); console.log(...message); });
  await page.setRequestInterception(true);
  page.on('request', request => {
    const { hostname, pathname } = new URL(request.url());
    if (hostname !== 'www.netflix.com') return request.continue();
    if (pathname.startsWith('/watch')) return request.respond({ status: 200, contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': "style-src 'nonce-mock'; img-src 'self'" }, body: html });
    if (pathname.startsWith('/mock/video/')) return request.respond({ status: 200, contentType: 'video/mp4', body: fs.readFileSync(here(`media/${path.basename(pathname)}`)) });
    if (pathname.startsWith('/mock/')) return request.respond({ status: 200, contentType: 'application/xml; charset=utf-8', body: imsc(lines, pathname.slice(6)) });
    request.respond({ status: 404, body: '' });
  });
  await page.goto('https://www.netflix.com/watch/81234567');
  const started = Date.now(), panel = check => page.waitForFunction(check, { timeout: 30000, polling: 50 }).then(() => Date.now() - started);
  const stages = await Promise.all([
    panel(() => document.querySelector('langsubs-panel')?.shadowRoot.querySelectorAll('.row').length === 1500),
    panel(() => document.querySelector('langsubs-panel')?.shadowRoot.querySelector('.row .w')),
    panel(() => /known/.test(document.querySelector('langsubs-panel')?.shadowRoot.querySelector('.summary')?.textContent)),
  ]);
  console.log(`ms after load, engine starting cold: 1,500 lines ${stages[0]}, words ${stages[1]}, colours ${stages[2]}`);
  await page.waitForFunction(() => document.querySelector('langsubs-panel')?.shadowRoot.querySelectorAll('.row .translation').length > 1400
    && /known/.test(document.querySelector('langsubs-panel').shadowRoot.querySelector('.summary').textContent), { timeout: 30000 });
  assert.deepEqual(await page.evaluate(() => window.selections), ['T:ja', 'T:en'], 'the plain Japanese track is loaded, then the viewer’s own track is restored');

  // Every change of line, with how far the video was from the line's start.
  const timing = await page.evaluate(async () => {
    const video = document.querySelector('video'), line = document.querySelector('langsubs-overlay').shadowRoot.querySelector('.line'), seen = [];
    let last = line.textContent;
    const observer = new MutationObserver(() => { if (line.textContent !== last) { last = line.textContent; seen.push(video.currentTime * 1000); } });
    observer.observe(line, { childList: true });
    await new Promise(resolve => setTimeout(resolve, 10000));
    observer.disconnect();
    return seen;
  });
  const late = timing.map(time => (time - 1000 + 3000) % 3000);
  console.log('lines changed', timing.length, 'times; late by', late.map(Math.round).join(', '), 'ms');
  assert.ok(timing.length >= 3 && late.every(ms => ms < 60), 'lines change on time');
  const readings = await page.evaluate(() => [...document.querySelector('langsubs-panel').shadowRoot.querySelectorAll('.row')][2].querySelector('ruby').textContent);
  assert.equal(readings, '竜二りゅうじ', 'the reading Netflix gives is used');

  // Shortcuts, seeking through the player, and auto-pause.
  const now = () => page.evaluate(() => ({ time: document.querySelector('video').currentTime * 1000, paused: document.querySelector('video').paused, seeks: window.seeks.length }));
  const before = await now();
  await page.keyboard.press('d');
  await wait(200);
  const after = await now();
  assert.equal(after.seeks, before.seeks + 1);
  assert.ok(after.time > before.time);
  await page.keyboard.press('q');
  await wait(3600);
  const paused = await now();
  assert.ok(paused.paused, 'auto-pause stops');
  assert.ok(Math.abs((paused.time - 3700) % 3000) < 80 || Math.abs((paused.time - 3700) % 3000 - 3000) < 80 || Math.abs((paused.time - 3700) % 3000 + 3000) < 80, `at a line's end, not ${paused.time}`);
  assert.ok(await page.evaluate(() => !document.querySelector('langsubs-overlay').shadowRoot.querySelector('.box').hidden), 'and the line stays up');
  await page.evaluate(() => document.querySelector('video').play());
  await wait(600);
  assert.ok(!(await now()).paused, 'playing continues past it');
  await page.keyboard.press('q');

  // The list covers neither the video nor its controls, also after Netflix has rewritten its classes or its player.
  const edges = () => page.evaluate(() => {
    const right = selector => Math.round(document.querySelector(selector).getBoundingClientRect().right), line = document.querySelector('langsubs-overlay').getBoundingClientRect();
    return { video: right('video'), controls: right('.controls'), center: Math.round(line.x + line.width / 2) };
  });
  await page.mouse.move(300, 300);
  await page.mouse.move(320, 320);
  await wait(300);
  assert.deepEqual(await edges(), { video: 980, controls: 980, center: 490 });
  await page.evaluate(() => { document.querySelector('.watch-video').removeAttribute('data-langsubs-stage'); document.querySelector('langsubs-overlay').remove(); });
  await page.mouse.move(340, 340);
  await wait(600);
  assert.deepEqual(await edges(), { video: 980, controls: 980, center: 490 }, 'put back if lost');

  // With the translation only on hover there is no empty box in its place.
  const box = () => page.evaluate(() => getComputedStyle(document.querySelector('langsubs-overlay').shadowRoot.querySelector('.translation')).backgroundColor);
  await page.keyboard.press('w');
  await wait(300);
  assert.equal(await box(), 'rgba(0, 0, 0, 0)');
  await page.keyboard.press('w');
  await wait(300);
  assert.notEqual(await box(), 'rgba(0, 0, 0, 0)');

  // Cards. Every line has its own tone, so a recording shows which line it is of.
  const folder = fs.mkdtempSync(path.join(shots ?? '.', 'cards-'));
  const video = () => page.evaluate(() => { const v = document.querySelector('video'); return { time: v.currentTime * 1000, paused: v.paused, muted: v.muted, volume: v.volume, rate: v.playbackRate }; });
  const hover = async (where, index, text) => {
    if (where === 'list') await page.evaluate(i => document.querySelector('langsubs-panel').shadowRoot.querySelectorAll('.row')[i].scrollIntoView({ block: 'center' }), index);
    const spot = await page.evaluate((where, i, text) => {
      const box = where === 'list' ? document.querySelector('langsubs-panel').shadowRoot.querySelectorAll('.row')[i] : document.querySelector('langsubs-overlay').shadowRoot.querySelector('.line');
      const r = [...box.querySelectorAll('.w')].find(w => w.textContent.replace(/[ぁ-ん\s]/g, '').startsWith(text)).getBoundingClientRect();
      return [r.x + r.width / 2, r.bottom - 6];
    }, where, index, text);
    await page.mouse.move(...spot, { steps: 3 });
    await page.waitForFunction(() => document.querySelector('langsubs-popup')?.shadowRoot.querySelector('.popup:not([hidden]) .add'), { timeout: 3000 });
  };
  const press = async () => {
    const [x, y] = await page.evaluate(() => { const r = document.querySelector('langsubs-popup').shadowRoot.querySelector('.add').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.click(x, y);
  };
  const said = () => page.evaluate(() => { const p = document.querySelector('langsubs-popup').shadowRoot; return `${p.querySelector('.add').textContent}|${p.querySelector('.head .error')?.textContent ?? ''}`; });
  const settled = () => page.waitForFunction(() => /Added|^\+ Anki/.test(document.querySelector('langsubs-popup').shadowRoot.querySelector('.add').textContent), { timeout: 20000 });
  const check = (label, index, note) => {
    const sound = anki.files.get(/\[sound:(.*?)\]/.exec(note.fields.SentenceAudio)?.[1]), picture = anki.files.get(/src="(.*?)"/.exec(note.fields.DefinitionPicture)?.[1]);
    assert.ok(sound && picture, `${label}: sound and picture are stored`);
    fs.writeFileSync(`${folder}/${label}.mp3`, sound);
    fs.writeFileSync(`${folder}/${label}.jpg`, picture);
    const heard = tone(`${folder}/${label}.mp3`);
    console.log(label, JSON.stringify(heard), `${(sound.length / 1000).toFixed(0)} kB sound, ${(picture.length / 1000).toFixed(0)} kB picture`);
    assert.ok(Math.abs(heard.hz - (400 + 100 * index)) <= 10, `${label}: the sound is line ${index}'s, not ${heard.hz} Hz`);
    assert.ok(heard.level > 0.5 && Math.abs(heard.seconds - 3.3) < 0.4, `${label}: loud, and as long as the line`);
  };

  // The dictionary card stays clear of the readings, and the button that opens the list of Netflix's own.
  await page.evaluate(() => { const v = document.querySelector('video'); v.pause(); v.currentTime = 23.2; });
  await wait(600);
  await hover('video', 7, '馬鹿');
  assert.ok(await page.evaluate(() => {
    const card = document.querySelector('langsubs-popup').shadowRoot.querySelector('.popup').getBoundingClientRect(), reading = document.querySelector('langsubs-overlay').shadowRoot.querySelector('.w.open rt').getBoundingClientRect();
    return reading.height > 0 && card.bottom <= reading.top;
  }), 'the reading is not covered');
  await page.mouse.move(5, 5);
  await wait(600);
  await inside(async () => { const { settings } = await browser.storage.local.get('settings'); await browser.storage.local.set({ settings: { ...settings, panel: false } }); });
  await page.bringToFront();
  await wait(500);
  const opener = await page.evaluate(() => { const r = document.querySelector('langsubs-overlay').shadowRoot.querySelector('.opener').getBoundingClientRect(); return [r.top, r.height]; });
  assert.ok(opener[0] >= 100 && opener[1] > 0, `the button is below the player's: ${opener}`);
  await inside(async () => { const { settings } = await browser.storage.local.get('settings'); await browser.storage.local.set({ settings: { ...settings, panel: true } }); });
  await page.bringToFront();
  await wait(600);

  // From the line on screen, with the volume low and the video playing: it plays on afterwards.
  await page.evaluate(() => { const v = document.querySelector('video'); v.volume = 0.2; v.currentTime = 23.2; v.play(); });
  await wait(500);
  await hover('video', 7, '証拠').catch(() => {});
  await page.mouse.move(5, 5); await wait(600);
  await page.evaluate(() => { document.querySelector('video').currentTime = 23.2; });
  await wait(300);
  await hover('video', 7, '馬鹿');
  const start = await video();
  assert.ok(start.paused, 'hovering pauses');
  if (shots) await page.screenshot({ path: `${shots}/netflix-1.png` });
  await press();
  await wait(1200);
  console.log('while recording:', await said());
  if (shots) await page.screenshot({ path: `${shots}/netflix-2-recording.png` });
  await settled();
  console.log('then:', await said());
  const end = await video();
  assert.ok(end.paused && Math.abs(end.time - start.time) < 60 && end.volume === 0.2, `the video is back where it was: ${JSON.stringify([start, end])}`);
  check('from-the-video', 7, anki.added[0]);
  // Nothing but the video: where Firefox's button, the card and the subtitles were, its plain stripes show.
  const spots = { 'pop-out button': [900, 408, [0, 235, 255]], card: [400, 330, [255, 240, 0]], subtitles: [240, 510, [0, 215, 0]] };
  for (const [name, [x, y, color]] of Object.entries(spots)) {
    const { stdout } = spawnSync('ffmpeg', ['-loglevel', 'error', '-i', `${folder}/from-the-video.jpg`, '-vf', `scale=960:540,crop=24:12:${x - 12}:${y - 6},scale=1:1:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    assert.ok(color.every((value, i) => Math.abs(value - stdout[i]) < 40), `no ${name} in the picture: ${[...stdout]}`);
  }
  console.log('added', JSON.stringify(anki.added[0]));
  const { fields } = anki.added[0];
  assert.equal(anki.added[0].deckName, '日本語::Mining');
  assert.ok(fields.Expression && fields.ExpressionReading && /<li>/.test(fields.MainDefinition) && /<b>/.test(fields.Sentence) && /\[.+\]/.test(fields.SentenceFurigana) && fields.SentenceEnglish && Number(fields.FreqSort));
  await page.mouse.move(5, 5);
  await wait(600);
  assert.ok(!(await video()).paused, 'and plays on once the card closes');

  // From another line in the list, muted and paused: it stays both.
  await page.evaluate(() => { const v = document.querySelector('video'); v.muted = true; v.playbackRate = 1.5; v.pause(); v.currentTime = 40; });
  await wait(300);
  await hover('list', 3, '準備');
  await press();
  await settled();
  console.log('then:', await said());
  const list = await video();
  assert.ok(list.paused && list.muted && list.rate === 1.5 && Math.abs(list.time - 40000) < 60, JSON.stringify(list));
  check('from-the-list', 3, anki.added[1]);

  // A word that has a card is refused before anything plays; an interrupted recording adds nothing.
  await page.mouse.move(5, 5); await wait(600);
  await hover('list', 2, '宿題');
  await press();
  await settled();
  assert.match(await said(), /already have a card/);
  await page.mouse.move(5, 5); await wait(600);
  await hover('list', 4, '荷物');
  await press();
  await wait(1200);
  await page.evaluate(() => document.querySelector('video').pause());
  await settled();
  assert.match(await said(), /interrupted/);
  assert.equal(anki.added.length, 2);
  await page.mouse.move(5, 5);
  await page.evaluate(() => { const v = document.querySelector('video'); v.muted = false; v.volume = 1; v.playbackRate = 1; });

  // The same in full screen.
  await page.evaluate(() => document.querySelector('.watch-video').requestFullscreen());
  await wait(1200);
  await hover('list', 8, '魔王');
  await press();
  await settled();
  console.log('full screen:', await said());
  check('full-screen', 8, anki.added[2]);
  const width = await page.evaluate(() => innerWidth);
  assert.deepEqual(await edges(), { video: width - 380, controls: width - 380, center: (width - 380) / 2 }, 'in full screen the list covers nothing either');
  if (shots) await page.screenshot({ path: `${shots}/netflix-3-fullscreen.png` });
  await page.mouse.move(5, 5);
  await page.evaluate(() => document.exitFullscreen());
  await wait(800);
  await wait(600);

  // Marking a word by hand recolours it everywhere.
  const marked = () => page.evaluate(() => [...document.querySelector('langsubs-panel').shadowRoot.querySelectorAll('.row .w')].filter(w => w.textContent.startsWith('荷物')).map(w => w.className));
  assert.ok((await marked()).every(name => name === 'w unknown'));
  await inside(() => browser.storage.local.set({ overrides: { 荷物: 'known' } }));
  await wait(1200);
  assert.ok((await marked()).length === 150 && (await marked()).every(name => name === 'w known'));
  await page.mouse.move(100, 100);
  await wait(600);

  const layout = await page.evaluate(() => [document.querySelector('.watch-video--player-view').getBoundingClientRect().width, innerWidth, getComputedStyle(document.querySelector('.player-timedtext')).display]);
  assert.deepEqual(layout, [980, 1360, 'none']);

  // Unused, the engine frees its memory; the next video has it back.
  await inside(() => { const later = setTimeout; window.setTimeout = (run, ms) => later(run, ms >= 60_000 ? 50 : ms); });
  await page.goto('about:blank');
  await wait(700);
  await page.goto('https://www.netflix.com/watch/81234567');
  await page.waitForFunction(() => /known/.test(document.querySelector('langsubs-panel')?.shadowRoot.querySelector('.summary')?.textContent), { timeout: 20000 });
  assert.deepEqual(problems, []);
  console.log('ok');
} finally { await close(); anki.close(); }
