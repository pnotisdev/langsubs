// The built extension on a real YouTube page, with the caption files replaced by made-up ones.
// YouTube gives automated browsers no caption token, so that part is not covered here.
//   node test/e2e-youtube.mjs [folder for screenshots]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, listen, tone, wait } from './browser.mjs';
import { fixture, json3 } from './fixture.mjs';
import { mockAnki } from './mock-anki.mjs';

const shots = process.argv[2], lines = fixture(400), anki = await mockAnki(), { browser, inside, close } = await launch();
const problems = [];
try {
  await inside(url => browser.storage.local.set({ settings: { anki: { url, wordFields: { Lapis: 'Expression' } } } }), anki.url);
  const page = await browser.newPage();
  listen(page, (...message) => { problems.push(message.join(' ')); console.log(...message); });
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname !== '/api/timedtext') return request.continue();
    const body = json3(lines, url.searchParams.get('tlang') === 'en' || url.searchParams.get('lang') === 'en' ? 'en' : 'ja');
    request.respond({ status: 200, contentType: 'application/json', body });
  });
  await page.evaluateOnNewDocument(() => { // the token this browser isn't given
    setInterval(() => {
      for (const track of document.querySelector('#movie_player')?.getAudioTrack?.()?.captionTracks ?? []) {
        if (!/[?&]pot=[^&]/.test(track.url)) track.url = track.url.replace(/&pot=/, '') + '&pot=test';
      }
    }, 50);
  });
  await page.goto('https://www.youtube.com/watch?v=_vleyqsv5mU', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#movie_player');
  // The cookie dialog of a new profile: decline.
  await page.waitForSelector('ytd-consent-bump-v2-lightbox tp-yt-paper-dialog', { visible: true, timeout: 8000 }).then(async () => {
    await page.evaluate(() => [...document.querySelectorAll('ytd-consent-bump-v2-lightbox button')].find(b => /^reject/i.test((b.ariaLabel || b.textContent).trim())).click());
    await page.waitForSelector('tp-yt-iron-overlay-backdrop.opened', { hidden: true, timeout: 5000 });
  }, () => {});

  const read = () => page.evaluate(() => {
    const panel = document.querySelector('langsubs-panel'), p = panel?.shadowRoot, o = document.querySelector('langsubs-overlay')?.shadowRoot;
    const box = element => { const r = element?.getBoundingClientRect(); return r && [r.x, r.y, r.width, r.height].map(Math.round); };
    return {
      old: !!p?.querySelector('#old'), message: p?.querySelector('.message')?.textContent, rows: p?.querySelectorAll('.row').length ?? 0, words: p?.querySelectorAll('.row .w').length ?? 0,
      translated: p?.querySelectorAll('.row .translation').length ?? 0, summary: p?.querySelector('.summary')?.innerText, mode: panel?.dataset.mode,
      line: o?.querySelector('.box:not([hidden]) .line')?.innerText, translation: o?.querySelector('.box:not([hidden]) .translation')?.innerText,
      panel: box(panel), player: box(document.querySelector('#movie_player')), subtitles: box(o?.querySelector('.box')), statuses: [...new Set([...(p?.querySelectorAll('.w') ?? [])].map(w => w.className))],
    };
  });
  const until = async (label, ready, ms = 25000) => {
    const start = Date.now();
    for (;;) {
      const state = await read();
      if (ready(state)) { console.log(`${label}: ${Date.now() - start} ms`); return state; }
      if (Date.now() - start > ms) throw new Error(`${label} timed out: ${JSON.stringify(state)}`);
      await wait(50);
    }
  };
  const shot = name => shots && page.screenshot({ path: `${shots}/${name}.png` });
  const seek = async time => { await page.evaluate(t => { document.querySelector('video').currentTime = t; }, time); await wait(700); };

  await until('lines', s => s.rows === 400);
  await until('translation', s => s.translated > 300);
  await until('colours from Anki', s => /known/.test(s.summary ?? ''));
  // Ads come first; the subtitles wait for them.
  for (const until = Date.now() + 75000; ; await wait(500)) {
    const ad = await page.evaluate(() => {
      const r = [...document.querySelectorAll('[class*="skip-ad-button"], [class*="ad-skip-button"]')].map(e => e.getBoundingClientRect()).find(r => r.width);
      return document.querySelector('#movie_player').classList.contains('ad-showing') && { skip: r && [r.x + r.width / 2, r.y + r.height / 2] };
    });
    if (!ad) break;
    if (Date.now() > until) throw new Error('The ads did not end');
    if (ad.skip) await page.mouse.click(...ad.skip);
  }
  await seek(5.2);
  await page.evaluate(() => { const v = document.querySelector('video'); v.pause(); v.currentTime = 5.2; }); // the line stays while it is looked at
  let state = await until('the line there', s => s.line);
  console.log(state);
  assert.equal(state.mode, 'inline');
  await shot('youtube-1-default');

  const word = await page.evaluate(() => {
    const target = [...document.querySelector('langsubs-overlay').shadowRoot.querySelectorAll('.w')].find(w => w.textContent.length > 1), r = target.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  });
  await page.evaluate(() => document.querySelector('video').play());
  const hovered = Date.now();
  await page.mouse.move(...word);
  await page.waitForFunction(() => document.querySelector('langsubs-popup')?.shadowRoot.querySelector('.popup:not([hidden])'), { timeout: 5000 });
  console.log(`dictionary card: ${Date.now() - hovered} ms`);
  await shot('youtube-2-card');
  // A card with sound and a picture, into the mock Anki. The word hovered may have one: take another.
  const other = await page.evaluate(() => {
    const target = [...document.querySelector('langsubs-overlay').shadowRoot.querySelectorAll('.w.unknown')].find(w => /[一-龯]/.test(w.textContent)), r = target.getBoundingClientRect();
    return [r.x + r.width / 2, r.bottom - 8];
  });
  await page.mouse.move(...other, { steps: 3 });
  await wait(600);
  const card = () => page.evaluate(() => { const p = document.querySelector('langsubs-popup').shadowRoot, r = p.querySelector('.add').getBoundingClientRect(); return { at: [r.x + r.width / 2, r.y + r.height / 2], text: `${p.querySelector('.add').textContent} ${p.querySelector('.head .error')?.textContent ?? ''}` }; });
  const time = () => page.evaluate(() => document.querySelector('video').currentTime), before = await time();
  await page.mouse.move(...(await card()).at, { steps: 4 });
  await page.mouse.click(...(await card()).at);
  for (let i = 0; i < 100 && !/Added|\+ Anki/.test((await card()).text); i++) await wait(100);
  console.log('card:', (await card()).text, anki.added[0]?.fields.Expression, 'video at', before, 'then', await time());
  assert.equal(anki.added.length, 1);
  assert.ok(Math.abs(await time() - before) < 0.1);
  const folder = shots ?? fs.mkdtempSync(path.join(os.tmpdir(), 'langsubs-cards-'));
  for (const [name, data] of anki.files) fs.writeFileSync(`${folder}/${/word/.test(name) ? 'youtube-word.mp3' : `youtube-card${path.extname(name)}`}`, data);
  const heard = tone(`${folder}/youtube-card.mp3`);
  console.log([...anki.files].map(([name, data]) => `${name} ${data.length}`), heard);
  assert.ok(Math.abs(heard.seconds - 3.3) < 0.5 && fs.existsSync(`${folder}/youtube-card.jpg`));
  await page.mouse.move(5, 5);
  await wait(600);
  assert.ok(await page.evaluate(() => document.querySelector('langsubs-popup').shadowRoot.querySelector('.popup').hidden), 'the card closes');

  await page.keyboard.press('t');
  state = await until('theatre layout', s => s.mode === 'dock' && s.player[2] < 1360 - 370);
  await wait(500);
  await shot('youtube-3-theatre');
  await page.keyboard.press('f');
  await wait(1500);
  console.log('full screen', (state = await read()));
  await shot('youtube-4-fullscreen');
  await page.keyboard.press('f');
  await wait(800);
  await page.keyboard.press('t');
  await until('default layout again', s => s.mode === 'inline');
  await page.evaluate(() => document.querySelector('langsubs-panel').shadowRoot.querySelectorAll('.tab')[1].click());
  await wait(600);
  await shot('youtube-5-words');
  await page.evaluate(() => document.querySelector('langsubs-panel').shadowRoot.querySelectorAll('.tab')[2].click());
  await wait(300);
  await shot('youtube-6-settings');

  // Another video, without a page load.
  await page.evaluate(() => document.querySelector('langsubs-panel').shadowRoot.querySelectorAll('.tab')[0].click());
  const next = await page.evaluate(() => {
    window.samepage = true;
    document.querySelector('langsubs-panel').shadowRoot.querySelector('.row').id = 'old';
    const link = [...document.querySelectorAll('#secondary a[href^="/watch?v="]')].find(a => !a.href.includes('_vleyqsv5mU') && !a.href.includes('list=') && a.offsetHeight);
    link.click();
    return new URL(link.href).searchParams.get('v');
  });
  await page.waitForFunction(id => location.search.includes(id), { timeout: 10000 }, next);
  state = await until(`next video ${next}`, s => !s.old && (s.rows === 400 && /known/.test(s.summary)) || !s.old && /no (?:Japanese )?subtitles/.test(s.message ?? ''), 20000);
  console.log('next video:', state.rows, 'lines', state.message);
  assert.ok(await page.evaluate(() => window.samepage), 'the page was not reloaded');
  assert.equal(await page.evaluate(() => document.querySelectorAll('langsubs-panel').length), 1);
  assert.deepEqual(problems, []);
  console.log('ok');
} finally { await close(); anki.close(); }
