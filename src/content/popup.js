// The dictionary card shown over a word.
import { el, shadowHost } from './dom.js';
import { stars, statusOf, STATUS_LABELS } from './words.js';

const POS = {
  n: 'noun', pn: 'pronoun', 'adj-i': 'い-adjective', 'adj-ix': 'い-adjective', 'adj-na': 'な-adjective', 'adj-no': 'の-adjective', 'adj-pn': 'pre-noun',
  adv: 'adverb', 'adv-to': 'adverb (と)', vs: 'する verb', 'vs-i': 'する verb', 'vs-s': 'する verb', v1: 'ichidan verb', 'v1-s': 'ichidan verb', vk: 'irregular verb', vt: 'transitive', vi: 'intransitive',
  exp: 'expression', int: 'interjection', prt: 'particle', conj: 'conjunction', aux: 'auxiliary', 'aux-v': 'auxiliary verb', 'aux-adj': 'auxiliary adjective', cop: 'copula',
  ctr: 'counter', suf: 'suffix', pref: 'prefix', 'n-suf': 'noun suffix', 'n-pref': 'noun prefix', num: 'number', uk: 'usually kana', col: 'colloquial', sl: 'slang', arch: 'archaic', hon: 'honorific', hum: 'humble', pol: 'polite', fam: 'familiar', derog: 'derogatory', vulg: 'vulgar', abbr: 'abbreviation', 'on-mim': 'onomatopoeia', id: 'idiom', obs: 'obsolete', dated: 'dated', male: 'male speech', fem: 'female speech',
};
const describe = (code, labels) => POS[code] ?? (/^v5/.test(code) ? 'godan verb' : (labels[code] ?? code).replace(/\s*\(.*\)/, ''));
const MORA = /[^ゃゅょぁぃぅぇぉゎャュョァィゥェォヮ][ゃゅょぁぃぅぇぉゎャュョァィゥェォヮ]?/g;
const katakana = value => value.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));

/** The reading with its pitch drawn over it: high morae have a line, and the drop a corner. */
function pitch(reading, accent) {
  const drop = parseInt(accent, 10), morae = reading.match(MORA) ?? [];
  if (!Number.isInteger(drop)) return el('span.reading', {}, reading);
  return el('span.reading', { title: `Pitch accent ${accent}` }, ...morae.map((mora, i) => {
    const high = drop === 1 ? i === 0 : i > 0 && (drop === 0 || i < drop);
    return el(`span${high ? '.high' : ''}${high && i === drop - 1 ? '.drop' : ''}`, {}, mora);
  }));
}

export class Popup {
  /** actions: lookup(text, start), addNote(data, onStage), mark(form, value), marks(), opened(), closed(). */
  constructor(css, actions) {
    this.actions = actions;
    const { host, body } = shadowHost('langsubs-popup', css, 'popup');
    Object.assign(this, { host, body });
    body.hidden = true;
    body.addEventListener('mouseenter', () => clearTimeout(this.leaving));
    body.addEventListener('mouseleave', () => this.leave());
    this.request = 0;
  }

  /** Follows the pointer over the words inside a container; find(span) says which word a span is. */
  attach(container, find) {
    container.addEventListener('mouseover', event => {
      const span = event.target.closest?.('.w');
      if (!span) {
        clearTimeout(this.entering);
        return void (this.anchor && this.leave());
      }
      clearTimeout(this.leaving);
      if (span === this.anchor) return;
      clearTimeout(this.entering);
      this.entering = setTimeout(() => this.open(span, find(span)), this.anchor ? 90 : 60);
    });
    container.addEventListener('mouseleave', () => { clearTimeout(this.entering); this.leave(); });
  }

  /** Keeps the card open while it is being added to Anki. */
  hold(held) {
    this.held = held;
    if (!held && this.anchor && !this.body.matches(':hover') && !this.anchor.matches(':hover')) this.leave();
  }

  leave() {
    clearTimeout(this.leaving);
    if (this.held) return;
    this.leaving = setTimeout(() => this.close(), 300);
  }

  async open(span, target) {
    if (!target || !span.isConnected || this.held) return;
    const request = ++this.request;
    this.anchor?.classList.remove('open');
    this.anchor = span;
    span.classList.add('open');
    this.actions.opened();
    let found;
    try {
      found = await this.actions.lookup(target.text, target.word[0]);
    } catch (error) {
      found = { error: error.message };
    }
    if (request !== this.request) return;
    this.render(target, found);
    const parent = document.fullscreenElement ?? document.body;
    if (this.host.parentNode !== parent) parent.append(this.host);
    this.body.hidden = false;
    this.body.scrollTop = 0;
    this.place(span);
  }

  close() {
    clearTimeout(this.entering);
    if (!this.anchor) return;
    this.request++;
    this.anchor.classList.remove('open');
    this.anchor = null;
    this.body.hidden = true;
    this.actions.closed();
  }

  place(span) {
    const word = span.getBoundingClientRect(), gap = 8;
    const width = this.body.offsetWidth, height = this.body.offsetHeight;
    // Clear of the readings over the word too.
    const edge = Math.min(word.top, ...[...span.querySelectorAll('rt')].map(rt => rt.getBoundingClientRect()).filter(box => box.height).map(box => box.top));
    const above = edge - gap - height >= 8 || edge > innerHeight - word.bottom;
    const left = Math.max(8, Math.min(word.left + word.width / 2 - width / 2, innerWidth - width - 8));
    const top = Math.max(8, above ? edge - gap - height : Math.min(word.bottom + gap, innerHeight - height - 8));
    Object.assign(this.body.style, { left: `${left}px`, top: `${top}px` });
  }

  render(target, found) {
    const { word } = target, status = statusOf(word, this.actions.marks()), form = word[3];
    const groups = (found?.results ?? []).slice(0, 5).map(result => this.group(target, found, result));
    if (!groups.length) {
      // It can still become a card: with everything but a meaning.
      const reading = found?.reading || form;
      groups.push(el('div.group', {}, el('div.head', {}, el('div.names', {}, el('span.form', {}, form), reading !== form ? el('span.reading', {}, reading) : null),
        found?.error ? null : this.adder(target, { form, reading, entry: { s: [] } })), el('p.empty', {}, found?.error ?? 'Not in the dictionary')));
    }
    const mark = this.actions.marks()[form];
    const toggle = (value, label, title) => el(`button${mark === value ? '.on' : ''}`, {
      title, onclick: async () => { await this.actions.mark(form, mark === value ? null : value); this.render(target, found); },
    }, label);
    this.body.replaceChildren(
      el('div.groups', {}, ...groups),
      el('div.foot', {},
        el(`span.chip.${status}`, { title: word[5] ? `Your card: ${word[5]}` : '' }, word[5] && status === 'related' ? `Related: ${word[5]}` : mark ? `Marked ${mark}` : STATUS_LABELS[status]),
        el('span.space'),
        toggle('known', 'I know this', `Count ${form} as known, without a card`), toggle('ignored', 'Ignore', `Don't colour or count ${form}`)));
  }

  /** The "+ Anki" button for a word: {form, reading, entry}. */
  adder(target, word) {
    const add = el('button.add', { title: 'Add a card to Anki' }, '+ Anki');
    add.onclick = async () => {
      add.disabled = true;
      add.textContent = 'Adding…';
      add.parentNode.querySelectorAll('.error').forEach(old => old.remove());
      try {
        const { missing } = await this.actions.addNote({ ...target, ...word }, stage => { add.textContent = stage; });
        add.textContent = 'Added';
        if (missing.length) add.after(el('p.error', {}, `Added without ${missing.join(' and ')}.`));
      } catch (error) {
        add.disabled = false;
        add.textContent = '+ Anki';
        add.after(el('p.error', {}, /duplicate/.test(error.message) ? 'You already have a card for this.' : error.message));
      }
    };
    return add;
  }

  group(target, found, { form, length, entries }) {
    const [first] = entries, labels = found.labels ?? {};
    const spelled = first.k.find(k => k[0] === form)?.[0] ?? (first.k.length && !first.s[0].t?.includes('uk') ? first.k.find(k => !k[1])?.[0] : null) ?? form;
    const reading = (first.r.find(r => r[0] === form) ?? first.r.find(r => katakana(r[0]) === found.reading && length === 1) ?? first.r.find(r => !r[1]) ?? first.r[0])[0];
    const accent = length === 1 && katakana(reading) === found.reading ? found.accent : '';
    const add = this.adder(target, { form: spelled, reading, entry: first });
    return el('div.group', {},
      el('div.head', {}, el('div.names', {}, el('span.form', {}, spelled), spelled !== reading || accent ? pitch(reading, accent) : null, stars(first.f)), add),
      ...entries.slice(0, length === 1 ? 4 : 1).map((entry, i) => el('div.entry', {},
        entry.parts ? el('div.other', {}, 'Not in the dictionary as one word. Its parts:') : i ? el('div.other', {}, [entry.k.find(k => !k[1])?.[0], entry.r[0][0]].filter(Boolean).join('・')) : null,
        el('ol', {}, ...entry.s.slice(0, i ? 2 : 6).map((sense, n, all) => {
          const tags = [...(n && String(sense.p) === String(all[n - 1].p) ? [] : sense.p), ...(sense.t ?? [])];
          return el('li', {}, tags.length ? el('span.tags', {}, [...new Set(tags.map(code => describe(code, labels)))].join(', ')) : null, sense.g.slice(0, 6).join('; '), sense.i ? el('span.info', {}, sense.i) : null);
        })))));
  }
}
