// Records a line's sound and takes a picture of the scene.
//
// The sound is taken from the <video> with Web Audio, which Firefox also allows for protected video.
// A picture is drawn from the video itself where that is allowed; otherwise Firefox takes it from the
// tab, with everything but the video hidden for that moment.

const LEAD = 250, TAIL = 350;       // sound kept around the line, ms
const LONGEST = 30_000;             // a longer "line" is a sign that stays on screen
const SEEK_PATIENCE = 10_000;
const PICTURE_WIDTH = 960;

/** The viewer did something else meanwhile: no card then, rather than half of one. */
export class Interrupted extends Error {
  constructor() { super('The recording was interrupted, so no card was added. Try again.'); }
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---- sound -----------------------------------------------------------------------------------

const taps = new WeakMap();

/** Once a video's sound is taken it has to go through us from then on, so the tap stays and passes it to the speakers. */
function tap(video) {
  const existing = taps.get(video);
  if (existing) return existing;
  const context = new AudioContext(), output = context.createMediaStreamDestination(), level = context.createGain();
  let speakers = null;
  try {
    const source = context.createMediaElementSource(video);
    speakers = context.createGain();
    context.destination.channelCount = Math.max(2, context.destination.maxChannelCount); // surround stays surround
    source.connect(speakers).connect(context.destination);
    source.connect(level);
  } catch (error) {
    // The site already takes the sound itself. A copy can be had, unless the video is protected.
    if (error.name !== 'InvalidStateError') throw error;
    context.createMediaStreamSource(video.mozCaptureStream()).connect(level);
  }
  level.connect(output);
  const made = { context, output, level, speakers };
  taps.set(video, made);
  return made;
}

/** The recorded sound follows the player's volume, so this undoes it; a muted video stays quiet for the viewer. */
function fullVolume(video, { level, speakers }) {
  const { muted, volume } = video;
  if (muted || volume < 0.02) {
    if (speakers) speakers.gain.value = 0;
    video.muted = false;
    if (volume < 0.02) video.volume = 1;
  }
  level.gain.value = 1 / video.volume;
  const follow = () => { level.gain.value = 1 / Math.max(video.volume, 0.02); };
  video.addEventListener('volumechange', follow);
  return () => {
    video.removeEventListener('volumechange', follow);
    if (!muted && volume >= 0.02) return;
    video.muted = muted;
    if (volume < 0.02) video.volume = volume;
    // The player's own mute takes a moment to reach the sound.
    if (speakers) setTimeout(() => { speakers.gain.value = 1; }, 300);
  };
}

// ---- pictures --------------------------------------------------------------------------------

/** Where the picture itself is, without the bars beside it. */
function pictureBox(video) {
  const box = video.getBoundingClientRect(), scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
  const width = video.videoWidth * scale, height = video.videoHeight * scale;
  const left = Math.max(0, box.left + (box.width - width) / 2), top = Math.max(0, box.top + (box.height - height) / 2);
  return { left, top, width: Math.min(width, innerWidth - left), height: Math.min(height, innerHeight - top) };
}

const painted = () => Promise.race([new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))), wait(150)]);

/** The frame showing now, as a JPEG buffer, or null. fromTab(area) has the background page take it from the tab. */
async function picture(video, fromTab) {
  if (!video.videoWidth) return null;
  if (!video.mediaKeys) {
    try {
      const scale = Math.min(1, PICTURE_WIDTH / video.videoWidth), canvas = document.createElement('canvas');
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88));
      if (blob) return await blob.arrayBuffer();
    } catch { /* from another site: the tab it is */ }
  }
  const root = document.documentElement, { left, top, width, height } = pictureBox(video);
  if (width < 50 || height < 50) return null; // scrolled away
  const { disablePictureInPicture } = video;
  video.disablePictureInPicture = true; // no "Pop out this video" button in the picture
  root.classList.add('langsubs-shot');
  try {
    await painted();
    return await fromTab({ rect: { x: left + scrollX, y: top + scrollY, width: width - 1, height }, scale: Math.min(devicePixelRatio, PICTURE_WIDTH / width) });
  } finally {
    video.disablePictureInPicture = disablePictureInPicture;
    root.classList.remove('langsubs-shot');
  }
}

// ---- a line ----------------------------------------------------------------------------------

/** Resolves when the video is at a time, moved there by the site's own player. */
async function moveTo(video, time, seek, signal) {
  const arrived = new Promise((resolve, reject) => {
    video.addEventListener('seeked', resolve, { once: true });
    signal.addEventListener('abort', () => reject(new Interrupted()), { once: true });
    setTimeout(() => reject(new Error('The video took too long to load')), SEEK_PATIENCE);
  });
  seek(time);
  await arrived;
}

/** Plays from the current position to a time and returns the sound; halfway() is called once at a time given. */
function play(video, tapped, { from, to, middle, halfway }, signal) {
  return new Promise((resolve, reject) => {
    const events = new AbortController(), on = (type, listener) => video.addEventListener(type, listener, { signal: events.signal });
    const recorder = new MediaRecorder(tapped.output.stream, { mimeType: 'audio/ogg;codecs=opus', audioBitsPerSecond: 160_000 }), chunks = [];
    let timer = 0;
    const end = action => {
      if (events.signal.aborted) return;
      events.abort();
      clearTimeout(timer);
      clearTimeout(patience);
      recorder.onstop = action;
      if (recorder.state === 'inactive') action(); else recorder.stop();
    };
    const fail = error => end(() => reject(error));
    const patience = setTimeout(() => fail(new Error('The video took too long to play')), (to - from) * 2 + SEEK_PATIENCE);
    const follow = () => {
      clearTimeout(timer);
      const time = video.currentTime * 1000;
      if (halfway && time >= middle) { halfway(); halfway = null; }
      if (time >= to) return end(async () => resolve(await new Blob(chunks).arrayBuffer()));
      timer = setTimeout(follow, Math.max(10, Math.min(halfway ? middle - time : Infinity, to - time)));
    };
    recorder.ondataavailable = event => chunks.push(event.data);
    recorder.onerror = event => fail(event.error ?? new Error('Firefox could not record the sound'));
    on('playing', () => {
      if (recorder.state === 'inactive') recorder.start(); else if (recorder.state === 'paused') recorder.resume();
      follow();
    });
    on('waiting', () => { if (recorder.state === 'recording') recorder.pause(); clearTimeout(timer); }); // loading: no gap in the sound
    on('ended', () => end(async () => resolve(await new Blob(chunks).arrayBuffer())));
    on('pause', () => { if (!video.ended) fail(new Interrupted()); });
    for (const type of ['seeking', 'emptied']) on(type, () => fail(new Interrupted())); // emptied: an ad, or another video
    signal.addEventListener('abort', () => fail(new Interrupted()), { signal: events.signal });
    video.play().catch(fail);
  });
}

/**
 * {recording, picture} of a line, playing it once if its sound is wanted. The picture is the frame
 * on screen if that belongs to the line, or else one from its middle. The video ends up where it was, paused.
 */
export async function captureLine(video, cue, { audio, picture: wanted, seek, fromTab, signal }) {
  const result = {}, before = video.currentTime * 1000, { playbackRate } = video;
  const take = () => picture(video, fromTab).then(taken => { result.picture = taken; }, error => console.warn('langsubs: picture', error));
  // Playback starts and stops below; the site's own state follows it.
  const tapped = audio ? tap(video) : null; // made while the click still counts as the viewer's wish for sound
  const running = tapped?.context.resume();
  if (!video.paused) video.pause();
  const inside = before >= cue.start - 50 && before <= cue.end + 50;
  if (wanted && inside) await take();
  if (signal.aborted) throw new Interrupted();
  let moved = false;
  const from = Math.max(0, cue.start - LEAD), to = Math.min(cue.end, cue.start + LONGEST) + TAIL, middle = (cue.start + Math.min(cue.end, cue.start + LONGEST)) / 2;
  if (audio) {
    const restore = fullVolume(video, tapped);
    let taking = null;
    try {
      await Promise.race([running, wait(2000)]);
      if (tapped.context.state !== 'running') throw new Error('Firefox did not allow recording the sound');
      moved = true;
      await moveTo(video, from, seek, signal);
      video.playbackRate = 1;
      result.recording = await play(video, tapped, { from, to, middle, halfway: wanted && !inside ? () => { taking = take(); } : null }, signal);
    } catch (error) {
      if (error instanceof Interrupted) throw error;
      console.warn('langsubs: sound', error);
    } finally {
      restore();
      video.playbackRate = playbackRate;
    }
    await taking;
  }
  if (!video.paused) video.pause();
  if (wanted && !inside && !result.picture) {
    moved = true;
    await moveTo(video, middle, seek, signal);
    await take();
  }
  if (moved) await moveTo(video, before, seek, signal).catch(error => { if (error instanceof Interrupted) throw error; });
  return result;
}
