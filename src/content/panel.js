// The list beside the video: every line, the words to learn, and quick settings.
import { el, icon, shadowHost } from './dom.js';
import { renderLine, stars, starsFor, STATUS_LABELS, tally } from './words.js';

const TO_LEARN = ['unknown', 'related', 'new', 'learning'];
const WORDS_SHOWN = 300;
const SLICE = 6; // ms
const SCROLL_REST = 4000; // following the video resumes this long after scrolling by hand

export class Panel {
  /** actions: seek(index), step(offset), change(settings), chooseTrack(kind, id), glosses(forms), refresh(), openOptions(). */
  constructor(css, { popup, actions }) {
    const { host, body } = shadowHost('langsubs-panel', css, 'panel');
    Object.assign(this, { host, body, actions, tab: 'lines', filter: new Set(TO_LEARN), rows: [], data: null });
    const button = (name, title, onclick) => el('button.icon', { title, onclick }, icon(name));
    const tab = (id, label) => el('button.tab', { onclick: () => this.open(id), data: { tab: id } }, label);
    this.auto = el('button.toggle', { title: 'Pause after every line (Q)', onclick: () => actions.change({ autoPause: !this.settings.autoPause }) }, 'Auto-pause');
    this.tabs = [tab('lines', 'Subtitles'), tab('words', 'Words'), tab('settings', 'Settings')];
    this.message = el('div.message', { hidden: true });
    this.lines = el('div.lines', { lang: 'ja' });
    this.words = el('div.words', { hidden: true });
    this.form = el('div.settings', { hidden: true });
    this.summary = el('div.summary');
    body.append(
      el('header', {}, ...this.tabs, el('span.space'), this.auto, button('close', 'Hide this list', () => actions.change({ panel: false }))),
      this.message, this.lines, this.words, this.form,
      el('footer', {}, button('previous', 'Previous line (A)', () => actions.step(-1)), button('repeat', 'Repeat line (S)', () => actions.step(0)),
        button('next', 'Next line (D)', () => actions.step(1)), this.summary, button('refresh', 'Read your cards from Anki again', () => actions.refresh())));
    popup.attach(this.lines, span => {
      const index = Number(span.closest('.row').dataset.i), { cues, words, shown } = this.data;
      return { text: cues[index].text, words: words[index], word: words[index][span.dataset.k], translation: shown?.[index], index };
    });
    this.lines.addEventListener('click', event => {
      const row = event.target.closest('.row');
      if (row && !String(getSelection())) actions.seek(Number(row.dataset.i));
    });
    for (const type of ['wheel', 'touchmove', 'pointerdown']) this.lines.addEventListener(type, () => { this.scrolledAt = Date.now(); }, { passive: true });
  }

  open(tab) {
    this.tab = tab;
    for (const button of this.tabs) button.classList.toggle('on', button.dataset.tab === tab);
    this.lines.hidden = tab !== 'lines' || !this.data;
    this.words.hidden = tab !== 'words' || !this.data;
    this.form.hidden = tab !== 'settings';
    this.message.hidden = !this.message.textContent || tab === 'settings';
    if (tab === 'words' && this.data) this.renderWords();
    if (tab === 'settings') this.renderSettings();
    if (tab === 'lines') this.follow(true);
  }

  say(text) {
    this.message.textContent = text ?? '';
    this.open(this.tab);
  }

  /** data: {cues, words (per cue, or null while they load), aligned, shown}. */
  setData(data, overrides) {
    this.data = data;
    this.active = -1;
    this.job = null;
    const list = document.createDocumentFragment();
    this.rows = (data?.cues ?? []).map((cue, i) => {
      const row = el('div.row', { data: { i } }, el('div.text', {}, cue.text.replace(/\n/g, ' ')));
      list.append(row);
      return row;
    });
    this.lines.replaceChildren(list);
    this.update({}, overrides);
    this.open(this.tab);
  }

  /** Something of the data arrived or changed: {words} or {aligned, shown}. Rows and scroll position stay. */
  update(changes, overrides) {
    Object.assign(this.data ?? {}, changes);
    this.overrides = overrides;
    this.summarize();
    if (this.tab === 'words') this.renderWords();
    if (this.data?.words || this.data?.aligned) this.paint();
  }

  /** Draws every row in short slices, from the current line on, so that the video never waits for the list. */
  async paint() {
    const job = this.job = {}, { rows, data } = this, first = Math.max(0, this.active - 5);
    for (let n = 0; n < rows.length;) {
      const until = document.hidden ? Infinity : performance.now() + SLICE;
      do {
        const i = (first + n++) % rows.length, translation = data.aligned?.[i];
        rows[i].firstChild.replaceChildren(renderLine(data.cues[i].text, data.words?.[i], this.overrides));
        if (translation && !rows[i].children[1]) rows[i].append(el('div.translation', { lang: '' }, translation));
      } while (n < rows.length && performance.now() < until);
      if (n < rows.length) await new Promise(resolve => setTimeout(resolve));
      if (job !== this.job) return;
    }
    this.follow();
  }

  summarize() {
    this.stats = this.data?.words ? tally(this.data.words, this.overrides) : null;
    if (!this.stats?.total || !this.anki?.counts) {
      this.summary.replaceChildren(el('span', {}, this.anki?.error ? 'Anki is offline' : ''));
      this.summary.title = this.anki?.error ?? '';
      return;
    }
    const { counts, total, known } = this.stats;
    this.summary.title = ['known', 'learning', 'new', 'related', 'unknown'].map(status => `${STATUS_LABELS[status]}: ${counts[status].toLocaleString()} (${Math.round(counts[status] / total * 100)}%)`).join('\n')
      + (this.anki.error ? `\n\n${this.anki.error}\nShowing the words from ${new Date(this.anki.at).toLocaleString()}.` : '');
    this.summary.replaceChildren(
      el('span', {}, `${Math.round(known * 100)}% known`, this.anki.error ? el('em', {}, ' · Anki offline') : null),
      el('div.bar', {}, ...['known', 'learning', 'new', 'related', 'unknown'].filter(status => counts[status]).map(status => el(`i.${status}`, { style: `flex-grow:${counts[status]}` }))));
  }

  setAnki(anki) {
    this.anki = anki;
    this.summarize();
  }

  activate(index) {
    this.rows[this.active]?.classList.remove('active');
    if (index < 0) return; // between lines the last one stays marked by position only
    this.active = index;
    this.rows[index]?.classList.add('active');
    this.follow();
  }

  follow(force = false) {
    const row = this.rows[this.active];
    if (!row || this.lines.hidden || (!force && (this.lines.matches(':hover') || Date.now() - (this.scrolledAt ?? 0) < SCROLL_REST))) return;
    this.lines.scrollTop = row.offsetTop - this.lines.clientHeight * 0.35;
  }

  // ---- words ---------------------------------------------------------------------------------

  async renderWords() {
    const { stats } = this;
    if (!stats) return void this.words.replaceChildren();
    const chips = TO_LEARN.map(status => el(`button.chip.${status}${this.filter.has(status) ? '.on' : ''}`, {
      onclick: () => { if (!this.filter.delete(status)) this.filter.add(status); this.renderWords(); },
    }, `${STATUS_LABELS[status]} ${stats.forms.filter(entry => entry.status === status).length}`));
    const entries = stats.forms.filter(entry => this.filter.has(entry.status)).sort((a, b) => b.count - a.count || a.line - b.line).slice(0, WORDS_SHOWN);
    const request = this.wordRequest = {};
    const meanings = await this.actions.glosses(entries.map(entry => entry.form)).catch(() => []);
    if (request !== this.wordRequest) return;
    this.words.replaceChildren(el('div.chips', {}, ...chips), ...entries.map((entry, i) => {
      const [reading, meaning, rank] = meanings[i] ?? ['', '', 0];
      return el('button.word', { title: entry.card ? `Related card: ${entry.card}` : 'Go to where it is first said', onclick: () => this.actions.seek(entry.line) },
        el(`span.form.${entry.status}`, { lang: 'ja' }, entry.form), el('span.reading', { lang: 'ja' }, reading !== entry.form ? reading : ''),
        starsFor(rank) ? stars(rank) : null, el('span.space'), el('span.count', {}, `×${entry.count}`), el('span.meaning', {}, meaning));
    }), entries.length ? '' : el('p.empty', {}, 'No words in the groups chosen above.'));
  }

  // ---- settings ------------------------------------------------------------------------------

  setTracks(tracks) {
    this.tracks = tracks;
    if (this.tab === 'settings') this.renderSettings();
  }

  apply(settings) {
    this.settings = settings;
    this.auto.classList.toggle('on', settings.autoPause);
    this.body.dataset.furigana = settings.furigana;
    this.body.dataset.translation = settings.translation;
    if (this.tab === 'settings' && !this.form.contains(this.host.shadowRoot.activeElement)) this.renderSettings();
  }

  renderSettings() {
    const { settings, actions } = this;
    const field = (label, control) => el('label', {}, el('span', {}, label), control);
    const select = (value, options, onchange) => el('select', { onchange: event => onchange(event.target.value) }, ...options.map(([id, label]) => el('option', { value: id, selected: id === value }, label)));
    const choice = (key, options) => select(settings[key], options, value => actions.change({ [key]: value }));
    const check = key => el('input', { type: 'checkbox', checked: settings[key], onchange: event => actions.change({ [key]: event.target.checked }) });
    const range = (key, min, max, step) => el('input', { type: 'range', min, max, step, value: settings[key], oninput: event => actions.change({ [key]: Number(event.target.value) }) });
    const { list = [], primary, secondary, extra = [] } = this.tracks ?? {};
    this.form.replaceChildren(
      ...(list.length ? [
        field('Subtitles', select(primary, list.map(track => [track.id, track.name]), id => actions.chooseTrack('primary', id))),
        field('Translation', select(secondary ?? '', [['', 'None'], ...extra.map(track => [track.id, track.name]), ...list.map(track => [track.id, track.name])], id => actions.chooseTrack('secondary', id))),
      ] : []),
      field('Show translation', choice('translation', [['show', 'Always'], ['hover', 'On hover'], ['hide', 'Never']])),
      field('Furigana', choice('furigana', [['unknown', 'Words you don’t know'], ['all', 'All kanji'], ['none', 'Never']])),
      field('Colour known words', check('colorKnown')),
      field('Pause while hovering a word', check('pauseOnHover')),
      field('Keyboard shortcuts', check('shortcuts')),
      field('Text size', range('fontScale', 0.6, 1.8, 0.05)),
      field('Height above the bottom', range('position', 2, 70, 1)),
      el('p.keys', {}, el('kbd', {}, 'A'), ' previous ', el('kbd', {}, 'S'), ' repeat ', el('kbd', {}, 'D'), ' next ', el('kbd', {}, 'Q'), ' auto-pause ', el('kbd', {}, 'W'), ' translation'),
      el('button.link', { onclick: () => actions.openOptions() }, 'Anki, cards and colours…'));
  }
}
