// Netflix's player lists every subtitle track but only holds the address of those it has loaded.
// Addresses are found by walking the player's state for objects of the right shape, which survives
// releases that rename the paths to them; a track without one is selected briefly so that the player
// fetches it. Both ideas are from asbplayer (MIT).
import { serve, wait } from './bridge.js';

const api = () => window.netflix?.appContext?.state?.playerApp;

function session() {
  const players = api()?.getAPI?.()?.videoPlayer, ids = players?.getAllPlayerSessionIds?.() ?? [];
  const id = ids.findLast(value => value.startsWith?.('watch')) ?? ids[ids.length - 1];
  return id === undefined ? null : { id, player: players.getVideoPlayerBySessionId(id) };
}

function addresses(id) {
  const root = api()?.getState?.()?.videoPlayer?.cadmiumPlayerRepository?.playersById?.[id];
  const found = new Map(), seen = new WeakSet(), stack = [[root, 0]];
  while (stack.length) {
    const [node, depth] = stack.pop();
    if (node === null || typeof node !== 'object' || depth > 20 || seen.has(node) || node instanceof Node || node instanceof ArrayBuffer || ArrayBuffer.isView(node)) continue;
    seen.add(node);
    try {
      if (node.type === 'timedtext' && typeof node.trackId === 'string' && typeof node.urls?.[0]?.url === 'string' && !found.has(node.trackId)) found.set(node.trackId, node.urls[0].url);
    } catch { continue; }
    for (const key of Object.keys(node)) {
      let value;
      try { value = node[key]; } catch { continue; }
      if (value !== null && typeof value === 'object') stack.push([value, depth + 1]);
    }
  }
  return found;
}

const readable = track => track.bcp47 && !track.isNoneTrack && !track.isForcedNarrative && !track.isImageBased;
let queue = Promise.resolve(); // tracks are fetched one at a time, since each may change the selected one

async function text(trackId) {
  const { id, player } = session() ?? {};
  if (!player) throw new Error('The Netflix player is not ready');
  let url = addresses(id).get(trackId);
  if (!url) {
    const previous = player.getTimedTextTrack(), track = player.getTimedTextTrackList().find(item => item.trackId === trackId);
    if (!track) throw new Error('This subtitle track is gone');
    await player.setTimedTextTrack(track);
    try {
      for (let i = 0; i < 50 && !url; i++) {
        await wait(100);
        url = addresses(id).get(trackId);
      }
    } finally {
      if (previous) await player.setTimedTextTrack(previous);
    }
    if (!url) throw new Error('Netflix did not load this subtitle track');
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Netflix answered ${response.status}`);
  return response.text();
}

serve({
  async tracks({ videoId }) {
    for (let i = 0; i < 100; i++, await wait(200)) {
      const { player } = session() ?? {}, tracks = player?.getTimedTextTrackList?.();
      if (!tracks?.length) continue;
      // The previous episode can still be loaded; its id is only waited out briefly, as some ids differ from the address.
      if (i < 20 && String(player.getMovieId?.() ?? videoId) !== videoId) continue;
      return tracks.filter(readable).map(track => {
        const described = track.rawTrackType === 'CLOSEDCAPTIONS' || track.trackType === 'CLOSEDCAPTIONS';
        return { id: track.trackId, language: track.bcp47, name: track.displayName + (described ? ' [CC]' : ''), described };
      });
    }
    throw new Error('waiting');
  },
  text({ id }) {
    const result = queue.then(() => text(id));
    queue = result.catch(() => {});
    return result;
  },
  // Moving Netflix's <video> directly breaks playback; its player has to do it.
  seek: ({ time }) => session()?.player.seek(time),
});
