// YouTube only serves captions to URLs carrying the player's own token ("pot"). The player adds it to
// its caption tracks shortly after playback starts, so they are read from there (as asbplayer does).
import { serve, wait } from './bridge.js';

const PATIENCE = 20_000;

serve({
  async tracks({ videoId }) {
    const until = Date.now() + PATIENCE;
    let playingSince = 0;
    for (; Date.now() < until; await wait(200)) {
      const player = document.querySelector('#movie_player');
      if (player?.getVideoData?.()?.video_id !== videoId) continue;
      const response = player.getPlayerResponse?.();
      if (response?.videoDetails?.videoId === videoId && !response.captions?.playerCaptionsTracklistRenderer?.captionTracks?.length) return [];
      const tracks = player.getAudioTrack?.()?.captionTracks ?? [];
      // The parameter can be there before its value is, and after moving to another video the player
      // can still hold the last one's tracks.
      const ready = track => { const query = new URL(track.url, location.href).searchParams; return query.get('pot') && query.get('v') === videoId; };
      if (tracks.some(ready)) {
        return tracks.map(track => {
          const url = new URL(track.url, location.href);
          url.searchParams.set('fmt', 'json3');
          url.searchParams.set('c', window.ytcfg?.get?.('INNERTUBE_CLIENT_NAME') || 'WEB');
          return { id: track.vssId, language: track.languageCode, name: track.displayName || track.languageName || track.languageCode, automatic: track.kind === 'asr', url: url.href };
        });
      }
      if (player.getPlayerState?.() !== 1 || player.classList.contains('ad-showing')) { playingSince = 0; continue; }
      playingSince ||= Date.now();
      // Normally the token is there within a second or two; loading the captions module asks for it.
      if (Date.now() - playingSince > 3000) player.loadModule?.('captions');
    }
    throw new Error('waiting');
  },
  async text({ url, translateTo }) {
    const address = new URL(url);
    if (address.origin !== location.origin || address.pathname !== '/api/timedtext') throw new Error('Not a YouTube subtitle address');
    if (translateTo) address.searchParams.set('tlang', translateTo);
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(address);
      if (response.ok) {
        const text = await response.text();
        if (text) return text;
        throw new Error('YouTube sent an empty subtitle file. Reload the page to try again.');
      }
      if (response.status !== 429 || attempt === 2) throw new Error(response.status === 429 ? 'YouTube is limiting translations right now. Try again in a few minutes.' : `YouTube answered ${response.status}`);
      await wait(1500 * (attempt + 1));
    }
  },
});
