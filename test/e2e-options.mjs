// The settings page against the AnkiConnect you have running (it only reads).
//   node test/e2e-options.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, wait } from './browser.mjs';

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'langsubs-profile-'));
let { inside, close } = await launch({ width: 1000, height: 1500, profile });
try {
  await inside(() => browser.runtime.openOptionsPage());
  // Automation can't reach this page itself, but the background page can.
  const read = () => inside(() => {
    const view = browser.extension.getViews({ type: 'tab' }).find(view => view.location.pathname === '/options.html'), page = view?.document;
    if (!page?.querySelector('.status.good, .status.bad')) return null;
    return {
      good: !!page.querySelector('.status.good'), status: page.querySelector('#status').textContent,
      types: [...page.querySelectorAll('.type.on')].map(e => e.innerText.replace(/\s*\n\s*/g, ' | ').slice(0, 110)),
      fields: Object.fromEntries([...page.querySelectorAll('#fields label')].map(e => [e.querySelector('span').textContent, e.querySelector('select').selectedOptions[0].textContent])),
    };
  });
  let state;
  for (let i = 0; i < 30 && !(state = await read()); i++) await wait(500);
  console.log(state);
  assert.ok(state?.good, 'Anki is open and answers');
  assert.equal(state.fields.SentenceAudio, 'Sentence audio');
  assert.equal(state.fields.DefinitionPicture, 'Picture from the video');
  await inside(() => {
    const view = browser.extension.getViews({ type: 'tab' })[0], input = view.document.querySelector('#knownInterval');
    input.value = 30;
    input.dispatchEvent(new view.Event('change'));
  });
  const saved = await inside(async () => (await browser.storage.local.get('settings')).settings.anki);
  assert.equal(saved.knownInterval, 30);
  assert.equal(saved.url, 'http://127.0.0.1:9000', 'other settings are kept');

  // Firefox started again, with the extension loaded again as about:debugging does.
  await close();
  close = async () => {};
  ({ inside, close } = await launch({ profile }));
  assert.equal((await inside(async () => (await browser.storage.local.get('settings')).settings?.anki?.knownInterval)), 30, 'settings survive a restart');
  console.log('ok');
} finally { await close(); fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
