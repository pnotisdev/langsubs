// Sound and pictures for cards: what the content script can't do itself.
import { Mp3Encoder } from '@breezystack/lamejs';

const RATE = 48000, KBPS = 96, BLOCK = 1152;
const SILENT = 0.0005, LOUD = 0.9, MOST_GAIN = 4;

/** Mono samples as an MP3, which every Anki app plays. Quiet speech is raised; null if there is only silence. */
export function encodeMp3(samples, rate = RATE) {
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  if (peak < SILENT) return null;
  const gain = Math.min(MOST_GAIN, LOUD / peak) * 32767, whole = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) whole[i] = Math.round(samples[i] * gain);
  const encoder = new Mp3Encoder(1, rate, KBPS), parts = [];
  for (let i = 0; i < whole.length; i += BLOCK) parts.push(encoder.encodeBuffer(whole.subarray(i, i + BLOCK)));
  parts.push(encoder.flush());
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) { result.set(part, at); at += part.length; }
  return result;
}

/** A recording from MediaRecorder as an MP3. */
export async function toMp3(recording) {
  const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(recording), { numberOfChannels, length } = sound;
  const mixed = new Float32Array(length);
  for (let i = 0; i < numberOfChannels; i++) sound.getChannelData(i).forEach((sample, at) => { mixed[at] += sample / numberOfChannels; });
  return encodeMp3(mixed, sound.sampleRate);
}

/** Part of a tab as Firefox shows it, or null if it is black, as video the system protects can be. */
export async function tabPicture(tabId, { rect, scale }) {
  const url = await browser.tabs.captureTab(tabId, { format: 'jpeg', quality: 88, rect, scale });
  const blob = await (await fetch(url)).blob(), image = await createImageBitmap(blob);
  const small = new OffscreenCanvas(32, 18).getContext('2d');
  small.drawImage(image, 0, 0, 32, 18);
  image.close();
  return small.getImageData(0, 0, 32, 18).data.some((value, i) => i % 4 !== 3 && value > 6) ? blob.arrayBuffer() : null;
}

// JapanesePod101 answers unknown words with a clip that says so; this is its hash.
const NOT_FOUND = 'ae6398b5a27bc8c0a771df6c907ade794be15518174773c58c7c7ddd17098906';

/** Someone saying the word, or null. */
export async function wordAudio(word, reading) {
  const query = new URLSearchParams(word === reading ? { kana: reading } : { kanji: word, kana: reading });
  const response = await fetch(`https://assets.languagepod101.com/dictionary/japanese/audiomp3.php?${query}`, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6000) });
  if (!response.ok) return null;
  const sound = await response.arrayBuffer(), hash = new Uint8Array(await crypto.subtle.digest('SHA-256', sound));
  return sound.byteLength < 1000 || hash.toHex() === NOT_FOUND ? null : sound;
}
