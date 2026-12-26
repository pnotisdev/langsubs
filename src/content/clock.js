// Follows the video's time through a list of cues. It sleeps until the next cue boundary instead of
// polling, so nothing runs between lines, while paused or in a background tab's idle time.
const EARLY = 40; // auto-pause stops this long before a line ends, ms

export class Clock {
  constructor(video, cues, onCue) {
    this.video = video;
    this.cues = cues;
    this.onCue = onCue;      // (index of the cue being shown, or -1)
    this.autoPause = false;
    this.current = undefined;
    this.pausedAt = -1;
    this.held = false;       // while a line is recorded, the subtitles stay as they are
    this.events = new AbortController();
    const { signal } = this.events;
    for (const type of ['play', 'playing', 'pause', 'ratechange', 'waiting', 'seeked']) video.addEventListener(type, () => this.update(), { signal });
    video.addEventListener('seeking', () => { this.pausedAt = -1; this.update(); }, { signal });
    this.update();
  }

  /** Index of the last cue that has started, or -1. */
  at(time) {
    let low = 0, high = this.cues.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.cues[middle].start <= time) low = middle + 1; else high = middle;
    }
    return low - 1;
  }

  update() {
    clearTimeout(this.timer);
    if (this.held) return;
    const { video, cues } = this, time = video.currentTime * 1000, index = this.at(time);
    const cue = cues[index], active = cue && time < cue.end;
    if (active && this.autoPause && !video.paused && !video.seeking && this.pausedAt !== index && time >= cue.end - EARLY - 10) {
      this.pausedAt = index;
      video.pause(); // the line stays up; playing again continues to the next
      return;
    }
    const shown = active ? index : -1;
    if (shown !== this.current) {
      this.current = shown;
      this.onCue(shown);
    }
    if (video.paused || video.seeking) return;
    let next = cues[index + 1]?.start ?? Infinity;
    if (active) next = Math.min(next, this.autoPause && this.pausedAt !== index ? cue.end - EARLY : cue.end);
    if (next < Infinity) this.timer = setTimeout(() => this.update(), Math.max(4, Math.min((next - time) / (video.playbackRate || 1), 2 ** 31 - 1)));
  }

  /** The cue shown now, or else the last one that was. */
  get nearest() { return Math.max(0, this.at(this.video.currentTime * 1000 + 1)); }

  stop() {
    clearTimeout(this.timer);
    this.events.abort();
  }
}
