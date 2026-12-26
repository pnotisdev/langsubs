// What differs between YouTube and Netflix: finding the video, its tracks, and where things go.
import { page } from './bridge.js';

const root = document.documentElement;

/** Beside the video, with the player narrowed by --langsubs-dock (page.css). */
function dock(host, width, box) {
  const parent = document.fullscreenElement ?? document.body;
  if (host.parentNode !== parent) parent.append(host);
  host.dataset.mode = 'dock';
  Object.assign(host.style, { width: `${width}px`, top: box ? `${box.top + scrollY}px` : '0', height: box ? `${box.height}px` : '100vh', position: box ? 'absolute' : 'fixed' });
  setDock(width);
}
function setDock(width) {
  const value = width ? `${width}px` : '';
  if (root.style.getPropertyValue('--langsubs-dock') === value) return;
  if (width) root.style.setProperty('--langsubs-dock', value); else root.style.removeProperty('--langsubs-dock');
  root.classList.toggle('langsubs-docked', !!width);
  dispatchEvent(new Event('resize')); // players size themselves from this
}

const youtube = {
  name: 'YouTube',
  waiting: 'The subtitles load once the video plays.',
  autoTranslate: true,
  videoId: () => location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null,
  player: () => document.querySelector('#movie_player'),
  video: () => document.querySelector('#movie_player video.html5-main-video'),
  controls: () => { const player = youtube.player(); return player && !player.classList.contains('ytp-autohide') ? (document.fullscreenElement ? 128 : 78) : 0; },
  busy: () => !!youtube.player()?.classList.contains('ad-showing'),
  tracks: videoId => page('tracks', { videoId }),
  load: (track, translateTo) => page('text', { url: track.url, translateTo }),
  seek(time) { youtube.video().currentTime = time / 1000; },
  watch(onNavigate, onLayout, signal) {
    document.addEventListener('yt-navigate-finish', onNavigate, { signal });
    const observer = new MutationObserver(onLayout);
    let watched = null;
    return () => { // called for each video: the player only exists from the first one on
      const player = youtube.player(), page = document.querySelector('ytd-watch-flexy');
      if (!player || watched === player) return;
      watched = player;
      observer.disconnect();
      observer.observe(player, { attributes: true, attributeFilter: ['class'] });
      if (page) observer.observe(page, { attributes: true, attributeFilter: ['theater', 'fullscreen', 'is-two-columns_'] });
      new ResizeObserver(onLayout).observe(player);
    };
  },
  place(host, width) {
    const watch = document.querySelector('ytd-watch-flexy');
    if (document.fullscreenElement) return dock(host, width);
    const wide = document.querySelector('#full-bleed-container');
    if (watch?.hasAttribute('theater') && wide) {
      dock(host, width, wide.getBoundingClientRect());
      return;
    }
    setDock(0);
    const column = document.querySelector('ytd-watch-flexy #secondary-inner');
    if (!column) return;
    if (column.firstElementChild !== host) column.prepend(host);
    host.dataset.mode = 'inline';
    Object.assign(host.style, { width: '', top: '', position: '', height: `${Math.max(360, youtube.player().offsetHeight)}px` });
  },
  unplace: () => setDock(0),
};

const netflix = {
  name: 'Netflix',
  waiting: 'Waiting for the Netflix player…',
  autoTranslate: false,
  videoId: () => /^\/watch\/(\d+)/.exec(location.pathname)?.[1] ?? null,
  player: () => document.querySelector('[data-uia="player"]') ?? document.querySelector('.watch-video--player-view') ?? netflix.video()?.parentElement,
  video: () => document.querySelector('.watch-video video, [data-uia="player"] video') ?? document.querySelector('video'),
  controls: () => document.querySelector('[data-uia="controls-standard"], .watch-video--bottom-controls-container') ? 150 : 0,
  busy: () => false,
  tracks: videoId => page('tracks', { videoId }),
  load: track => page('text', { id: track.id }),
  seek: time => page('seek', { time }),
  watch(onNavigate, onLayout, signal) {
    // Netflix changes pages without an event the content script can hear.
    let last = location.href;
    const timer = setInterval(() => { if (location.href !== last) { last = location.href; onNavigate(); } }, 500);
    signal.addEventListener('abort', () => clearInterval(timer));
    // Its controls come with the pointer and leave a few seconds after it rests.
    let next = 0, leaving = 0;
    document.addEventListener('mousemove', () => {
      if (!netflix.videoId() || Date.now() < next) return;
      next = Date.now() + 200;
      clearTimeout(leaving);
      setTimeout(onLayout, 50);
      leaving = setTimeout(onLayout, 4000);
    }, { signal, passive: true, capture: true });
    return () => {};
  },
  /** What gives up width for the list: all of the player, its controls included. */
  stages() {
    const whole = netflix.video()?.closest('.watch-video') ?? netflix.player(), full = document.fullscreenElement;
    if (!whole) return [];
    // The element in full screen always has the full width, so there it is what is inside it.
    return full && whole.contains(full) ? [...full.children].filter(child => !child.localName.startsWith('langsubs-')) : [whole];
  },
  place(host, width) {
    // An attribute, since Netflix writes its elements' classes anew whenever the controls come and go.
    const stages = netflix.stages();
    for (const old of document.querySelectorAll('[data-langsubs-stage]')) if (!stages.includes(old)) old.removeAttribute('data-langsubs-stage');
    for (const stage of stages) stage.setAttribute('data-langsubs-stage', '');
    dock(host, width);
  },
  placed: () => netflix.stages().every(stage => stage.hasAttribute('data-langsubs-stage')),
  unplace: () => setDock(0),
};

export const site = location.hostname.endsWith('netflix.com') ? netflix : youtube;
