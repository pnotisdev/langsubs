// The two subtitle lines over the video.
import { el, shadowHost } from './dom.js';
import { renderLine } from './words.js';

export class Overlay {
  constructor(css, { popup, onPanel }) {
    const { host, body } = shadowHost('langsubs-overlay', css, 'overlay');
    this.host = host;
    this.body = body;
    this.line = el('div.line', { lang: 'ja' });
    this.translation = el('div.translation');
    this.box = el('div.box', { hidden: true }, this.line, this.translation);
    this.opener = el('button.opener', { title: 'Show the subtitle list', onclick: onPanel }, 'あ');
    body.append(this.opener, this.box);
    popup.attach(this.line, span => this.cue && { ...this.cue, word: this.cue.words[span.dataset.k] });
  }

  /** cue: {text, words, translation, index}, or null between lines. */
  show(cue, overrides) {
    this.cue = cue;
    this.box.hidden = !cue;
    if (!cue) return;
    this.line.replaceChildren(renderLine(cue.text, cue.words, overrides, true));
    this.translation.textContent = cue.translation ?? '';
    this.translation.hidden = !cue.translation;
  }

  /** Keeps clear of the player's controls while they show (their height in px, or 0). */
  lift(height) {
    if (height === this.lifted) return;
    this.lifted = height;
    this.body.style.setProperty('--controls', `${height}px`);
  }

  apply(settings) {
    const { style, dataset } = this.body;
    style.setProperty('--scale', settings.fontScale);
    style.setProperty('--position', `${settings.position}%`);
    dataset.furigana = settings.furigana;
    dataset.translation = settings.translation;
    this.opener.hidden = settings.panel;
  }
}
