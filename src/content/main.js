// Ties a site, the engine and the interface together, one session per video.
import { Engine } from '../engine-client.js';
import { loadSettings, onSettings, saveSettings, setOverride } from '../settings.js';
import { alignTranslation, parseSubtitles } from '../subs/parse.js';
import { noteValues, uses } from '../engine/note.js';
import { captureLine } from './capture.js';
import { Clock } from './clock.js';
import { Overlay } from './overlay.js';
import { Panel } from './panel.js';
import { Popup } from './popup.js';
import { site } from './sites.js';
import css from './style.css';

const root = document.documentElement;
const isLanguage = (track, language) => track.language.toLowerCase().split('-')[0] === language.toLowerCase().split('-')[0];
const AUTO = 'auto:';
const STALE_MS = 2 * 60_000; // coming back to the tab after this long, perhaps from reviewing, reads Anki again

let settings, overrides, session = null, version = -1;
let mining = null; // an AbortController while a card is made
const engine = new Engine(() => ({ anki: settings.anki }), onWords);

const popup = new Popup(css, {
  lookup: (text, start) => engine.request('lookup', { text, start }),
  marks: () => overrides,
  mark: setMark,
  addNote,
  opened() {
    const video = session?.clock?.video;
    if (settings.pauseOnHover && video && !video.paused) {
      video.pause();
      session.resume = true;
    }
  },
  closed() {
    if (mining) return; // addNote() plays on when it is done
    if (session?.resume) session.clock?.video.play();
    if (session) session.resume = false;
  },
});
const overlay = new Overlay(css, { popup, onPanel: () => saveSettings({ panel: true }) });
const panel = new Panel(css, { popup, actions: {
  seek: goTo, step, chooseTrack, change: saveSettings,
  glosses: forms => engine.request('glosses', { forms }),
  refresh: () => engine.request('refresh').then(onWords, error => panel.say(error.message)),
  openOptions: () => browser.runtime.sendMessage({ type: 'open-options' }),
} });

// ---- a video ---------------------------------------------------------------------------------

function close() {
  mining?.abort();
  popup.close();
  session?.clock?.stop();
  session = null;
  root.classList.remove('langsubs-active');
  overlay.host.remove();
  panel.host.remove();
  site.unplace();
}

async function open() {
  const videoId = settings.enabled ? site.videoId() : null;
  if (session?.videoId === videoId) return;
  close();
  if (!videoId) return void engine.release();
  const current = session = { videoId, choice: {} };
  const alive = () => session === current;
  try {
    while (!site.video() || !site.player()) {
      await new Promise(resolve => setTimeout(resolve, 200));
      if (!alive()) return;
    }
    watchPlayer();
    site.player().append(overlay.host);
    panel.setData(null, overrides);
    panel.setTracks(null);
    panel.say('Loading subtitles…');
    layout();

    const tracks = await findTracks(alive);
    if (!alive()) return;
    current.tracks = tracks;
    const japanese = tracks.filter(track => isLanguage(track, 'ja'));
    current.primary = japanese.find(track => !track.automatic && !track.described) ?? japanese.find(track => !track.automatic) ?? japanese[0];
    if (!current.primary) return void panel.say(tracks.length ? 'This video has no Japanese subtitles.' : 'This video has no subtitles.');
    const translated = tracks.filter(track => isLanguage(track, settings.translationLanguage));
    current.secondary = (translated.find(track => !track.automatic && !track.described) ?? translated.find(track => !track.automatic))?.id
      ?? (site.autoTranslate ? AUTO + settings.translationLanguage : null);
    await show(current);
  } catch (error) {
    if (alive()) panel.say(error.message);
    console.warn('langsubs:', error);
  }
}

/** The tracks, waiting for playback if the site only gives them then. */
async function findTracks(alive) {
  for (;;) {
    try {
      return await site.tracks(session.videoId);
    } catch (error) {
      if (!alive()) return [];
      if (error.message !== 'waiting') throw error;
      panel.say(site.waiting);
    }
  }
}

/** Loads and shows the session's chosen tracks. */
async function show(current) {
  const load = current.load = {};
  const alive = () => session === current && current.load === load;
  const { primary, secondary, tracks } = current;
  panel.setTracks({
    list: tracks, primary: primary.id, secondary,
    extra: site.autoTranslate ? [{ id: AUTO + settings.translationLanguage, name: `Automatic (${settings.translationLanguage})` }] : [],
  });
  const translating = loadTranslation(primary, secondary, tracks).catch(error => { current.translationError = error.message; return []; });
  const cues = parseSubtitles(await site.load(primary), primary.automatic);
  if (!alive()) return;
  if (!cues.length) return void panel.say('This subtitle track is empty.');

  // The lines show at once; colours and the translation join as they arrive.
  current.cues = cues;
  current.words = null;
  current.shown = null;
  current.clock?.stop();
  panel.say('');
  panel.setData({ cues, words: null }, overrides);
  root.classList.add('langsubs-active');
  current.clock = new Clock(site.video(), cues, index => showCue(index));
  current.clock.autoPause = settings.autoPause;
  annotate(current);

  const translation = await translating;
  if (!alive() || !translation.length) return;
  const aligned = alignTranslation(cues, translation);
  // A translation spanning several lines is listed once, but stays on screen for all of them.
  let from = 0;
  current.shown = cues.map((cue, i) => {
    if (aligned[i]) return aligned[i];
    const middle = (cue.start + cue.end) / 2;
    while (from < translation.length && translation[from].end <= cue.start) from++;
    return translation.slice(from, from + 4).find(other => other.start <= middle && other.end > middle)?.text ?? '';
  });
  current.aligned = aligned;
  panel.update({ aligned, shown: current.shown }, overrides);
  showCue(current.clock.current);
}

async function loadTranslation(primary, secondary, tracks) {
  if (!secondary || secondary === primary.id) return [];
  if (secondary.startsWith(AUTO)) return parseSubtitles(await site.load(primary, secondary.slice(AUTO.length)), primary.automatic);
  const track = tracks.find(({ id }) => id === secondary);
  return track ? parseSubtitles(await site.load(track), track.automatic) : [];
}

async function annotate(current) {
  const { cues } = current;
  try {
    const result = await engine.request('annotate', { lines: cues.map(cue => [cue.text, cue.ruby]) });
    if (session !== current || current.cues !== cues) return;
    root.classList.toggle('langsubs-uncolored', !result.colored);
    for (const host of [overlay.host, panel.host]) host.toggleAttribute('uncolored', !result.colored);
    current.words = result.lines;
    current.version = result.version;
    panel.update({ words: result.lines }, overrides);
    showCue(current.clock.current);
    if (result.version < version) annotate(current); // the cards changed meanwhile
  } catch (error) {
    if (session === current) panel.say(error.message);
  }
}

function onWords(anki) {
  version = anki.version;
  panel.setAnki(anki);
  if (session?.words && session.version !== version) annotate(session);
}

function showCue(index) {
  if (!session?.clock && index === undefined) return;
  const cue = session?.cues?.[index];
  if (!cue || site.busy()) {
    if (!popup.anchor) overlay.show(null);
    return;
  }
  popup.anchor?.getRootNode() === overlay.host.shadowRoot && popup.close();
  overlay.show({ text: cue.text, words: session.words?.[index] ?? [], translation: session.shown?.[index], index }, overrides);
  panel.activate(index);
}

function chooseTrack(kind, id) {
  if (!session?.tracks) return;
  if (kind === 'primary') session.primary = session.tracks.find(track => track.id === id);
  else session.secondary = id || null;
  show(session).catch(error => panel.say(error.message));
}

// ---- moving around ---------------------------------------------------------------------------

function goTo(index) {
  const cue = session?.cues?.[index];
  if (!cue) return;
  mining?.abort();
  popup.close();
  session.clock.pausedAt = -1;
  site.seek(cue.start + 1);
  session.clock.video.play();
}

function step(offset) {
  if (!session?.clock) return;
  const index = session.clock.nearest;
  goTo(Math.max(0, Math.min(index + offset, session.cues.length - 1)));
}

const SHORTCUTS = {
  KeyA: () => step(-1), KeyS: () => step(0), KeyD: () => step(1),
  KeyQ: () => saveSettings({ autoPause: !settings.autoPause }),
  KeyW: () => saveSettings({ translation: settings.translation === 'show' ? 'hover' : 'show' }),
};
addEventListener('keydown', event => {
  if (!session?.cues || !settings.shortcuts || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  const target = event.composedPath()[0];
  if (target.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
  if (event.code === 'Escape' && popup.anchor) popup.close();
  const run = SHORTCUTS[event.code];
  if (!run || event.shiftKey) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (!event.repeat) run();
}, true);

// ---- words marked by hand, and cards -----------------------------------------------------------

async function setMark(form, value) {
  if (value) overrides[form] = value; else delete overrides[form];
  await setOverride(form, value);
}

/** Makes a card for a word: plays its line once for the sound, takes a picture, and carries on where the video was. */
async function addNote(target, onStage) {
  if (mining) throw new Error('Another card is being made.');
  if (site.busy()) throw new Error('Wait for the ad to end.');
  const current = session, { clock } = current, { video } = clock, cue = current.cues[target.index];
  const { deck, model, fields, tags } = settings.mining;
  const note = { deckName: deck, modelName: model, fields, tags: tags.split(/\s+/).filter(Boolean), options: { allowDuplicate: false } };
  const values = noteValues(target, { title: document.title, url: location.href });
  const playing = !video.paused || !!current.resume, abort = mining = new AbortController();
  popup.hold(true);
  let undisturbed = true;
  try {
    const problem = await engine.request('problem', { note, values });
    if (problem) throw new Error(problem);
    const audio = uses(fields, 'audio'), picture = uses(fields, 'picture');
    let captured = {};
    if (audio || picture) {
      onStage(audio ? 'Recording…' : 'Picture…');
      clock.held = true;
      if (popup.anchor?.getRootNode() === panel.host.shadowRoot) {
        clock.current = undefined; // the overlay shows the line being recorded, then what it had
        overlay.show({ text: cue.text, words: target.words, translation: target.translation, index: target.index }, overrides);
      }
      captured = await captureLine(video, cue, {
        audio, picture, signal: abort.signal, seek: site.seek, fromTab: area => engine.request('picture', area),
      }).catch(error => { undisturbed = false; throw error; });
    }
    onStage('Adding…');
    const name = `langsubs_${site.name.toLowerCase()}_${current.videoId}_${Math.round(cue.start)}`;
    return await engine.request('addNote', { note, values, media: { ...captured, name } });
  } finally {
    mining = null;
    clock.held = false;
    popup.hold(false);
    if (session === current) {
      // With the card still open the video waits, as it does for any open card.
      if (undisturbed && playing && !popup.anchor) video.play();
      current.resume = undisturbed && playing && !!popup.anchor;
      clock.update();
    }
  }
}

// ---- layout and settings -----------------------------------------------------------------------

let pending = 0;
function layout() {
  cancelAnimationFrame(pending);
  pending = requestAnimationFrame(() => {
    if (!session) return;
    if (settings.panel) site.place(panel.host, settings.panelWidth);
    else { panel.host.remove(); site.unplace(); }
    panel.follow(true);
  });
}

let wasBusy = false;
const life = new AbortController();
const watchPlayer = site.watch(() => open(), () => {
  const busy = site.busy();
  if (busy !== wasBusy) { wasBusy = busy; showCue(session?.clock?.current); }
  overlay.lift(site.controls());
  layoutIfNeeded();
}, life.signal);
// The player's class changes with every mouse move; only a different size or mode needs a new layout.
let shape = '';
function layoutIfNeeded() {
  const player = site.player(), watch = document.querySelector('ytd-watch-flexy');
  const now = [player?.offsetHeight, watch?.hasAttribute('theater'), !!document.fullscreenElement].join();
  // The site may have built its player anew, without what we added to it.
  const lost = session?.cues && player && !overlay.host.isConnected;
  if (lost) player.append(overlay.host);
  if (now !== shape || lost || (session && settings.panel && site.placed?.() === false)) { shape = now; layout(); }
}
document.addEventListener('fullscreenchange', () => { popup.close(); layout(); });
addEventListener('resize', event => { if (event.isTrusted) layout(); });
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (session?.words && Date.now() - hiddenAt > STALE_MS) engine.request('refresh').then(onWords, () => {});
});

function apply(next) {
  const before = settings;
  ({ settings, overrides } = next);
  for (const { host } of [overlay, panel, popup]) {
    for (const [status, color] of Object.entries(settings.colors)) host.style.setProperty(`--${status}`, color);
    host.toggleAttribute('color-known', settings.colorKnown);
  }
  overlay.apply(settings);
  panel.apply(settings);
  if (session?.clock) session.clock.autoPause = settings.autoPause, session.clock.update();
  if (!before) return;
  if (settings.panel !== before.panel || settings.panelWidth !== before.panelWidth) layout();
  if (settings.enabled !== before.enabled) open();
  if (JSON.stringify(settings.anki) !== JSON.stringify(before.anki)) engine.request('hello', { anki: settings.anki }).then(onWords, () => {});
  if (settings.translationLanguage !== before.translationLanguage) { const reopen = session; if (reopen) { close(); open(); } }
}

/** Marks changed: the same words, drawn again. */
function redraw() {
  if (!session?.words) return;
  panel.update({}, overrides);
  if (!popup.anchor) showCue(session.clock.current);
}

onSettings(next => {
  const marks = JSON.stringify(next.overrides), changed = marks !== lastMarks;
  lastMarks = marks;
  apply(next);
  if (changed) redraw();
});
let lastMarks;
loadSettings().then(saved => {
  lastMarks = JSON.stringify(saved.overrides);
  apply(saved);
  open();
});
