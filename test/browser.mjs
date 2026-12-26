// Starts the installed Firefox with a temporary profile and the built extension.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { here } from './helpers.mjs';

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * A copy of dist/ that also runs functions sent to it from a page on localhost: automation can't open
 * an extension's own pages in Firefox. Nothing of this is in the extension itself.
 */
function testCopy(folder) {
  fs.cpSync(here('../dist'), folder, { recursive: true, filter: from => path.basename(from) !== 'data' });
  fs.mkdirSync(path.join(folder, 'data'));
  for (const name of fs.readdirSync(here('../dist/data'))) fs.linkSync(here(`../dist/data/${name}`), path.join(folder, 'data', name));
  const file = path.join(folder, 'manifest.json'), manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.content_security_policy = "script-src 'self' 'unsafe-eval'; object-src 'self'";
  manifest.background.scripts.push('test-background.js');
  manifest.content_scripts.push({ matches: ['http://localhost/*'], js: ['test-hook.js'] });
  fs.writeFileSync(file, JSON.stringify(manifest));
  fs.writeFileSync(path.join(folder, 'test-background.js'), `browser.runtime.onMessage.addListener(({ test }) => test && (async () => {
    try { return { result: await (0, eval)(test) }; } catch (error) { return { error: String(error) }; }
  })());`);
  fs.writeFileSync(path.join(folder, 'test-hook.js'), `document.addEventListener('run', async event => {
    document.dispatchEvent(new CustomEvent('ran', { detail: JSON.stringify(await browser.runtime.sendMessage({ test: event.detail })) }));
  }); document.documentElement.dataset.ready = '';`);
}

export async function launch({ width = 1360, height = 800, headless = true, profile = null } = {}) {
  const folder = profile ?? fs.mkdtempSync(path.join(os.tmpdir(), 'langsubs-test-'));
  const browser = await puppeteer.launch({
    browser: 'firefox', executablePath: process.env.FIREFOX ?? 'C:/Program Files/Mozilla Firefox/firefox.exe', headless, userDataDir: folder,
    defaultViewport: { width, height }, args: [`--width=${width}`, `--height=${height}`],
    extraPrefsFirefox: {
      'intl.accept_languages': 'en-US, en',
      'full-screen-api.allow-trusted-requests-only': false, 'full-screen-api.warning.timeout': 0,
      'media.autoplay.default': 0, 'media.volume_scale': '0.0', // plays by itself, without a sound in the room; recordings are made before that
    },
  });
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'langsubs-copy-')), server = http.createServer((_, response) => response.end('<!doctype html>'));
  testCopy(copy);
  await new Promise(resolve => server.listen(0, resolve));
  await browser.installExtension(copy);
  return {
    browser,
    /** Runs a function in the extension's background page. */
    async inside(run, ...args) {
      const page = await browser.newPage();
      try {
        await page.goto(`http://localhost:${server.address().port}/`);
        await page.waitForSelector('[data-ready]');
        const { result, error } = JSON.parse(await page.evaluate(code => new Promise(resolve => {
          document.addEventListener('ran', event => resolve(event.detail), { once: true });
          document.dispatchEvent(new CustomEvent('run', { detail: code }));
        }), `(${run})(...${JSON.stringify(args)})`));
        if (error) throw new Error(error);
        return result;
      } finally { await page.close(); }
    },
    async close() {
      await browser.close();
      server.close();
      for (const each of profile ? [copy] : [copy, folder]) fs.rmSync(each, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    },
  };
}

/** Logs the page's errors and ours, not the site's chatter. */
export function listen(page, log = console.log) {
  page.on('console', message => { if (/langsubs|moz-extension/.test(message.text() + (message.location()?.url ?? ''))) log('console:', message.text()); });
  page.on('pageerror', error => { if (/moz-extension|langsubs/.test(error.stack ?? '')) log('error:', error.message, error.stack); });
}

/** The strongest tone in a sound file's middle and its length: the test videos have another tone for each line. */
export function tone(file) {
  const rate = 8000, { stdout } = spawnSync('ffmpeg', ['-loglevel', 'error', '-i', file, '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'], { maxBuffer: 1e8 });
  const samples = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length - stdout.length % 4));
  const from = samples.length >> 2, size = samples.length >> 1;
  let best = [0, 0];
  for (let hz = 300; hz < 3000; hz += 10) {
    let re = 0, im = 0;
    for (let i = 0; i < size; i++) { const a = 2 * Math.PI * hz * i / rate; re += samples[from + i] * Math.cos(a); im += samples[from + i] * Math.sin(a); }
    const power = Math.hypot(re, im) * 2 / size;
    if (power > best[1]) best = [hz, power];
  }
  return { hz: best[0], level: +best[1].toFixed(2), seconds: +(samples.length / rate).toFixed(2) };
}
