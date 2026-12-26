import { el } from './dom.js';

export const STATUS_NAMES = ['neutral', 'unknown', 'new', 'learning', 'known', 'related'];
export const STATUS_LABELS = { neutral: 'Not counted', unknown: 'Not in Anki', new: 'New card', learning: 'Learning', known: 'Known', related: 'Related card' };

/** A word's status, unless it was marked by hand. word: [start, end, status, form, ruby, related card]. */
export function statusOf(word, overrides) {
  const mark = overrides[word[3]];
  return mark === 'known' ? 'known' : mark === 'ignored' ? 'neutral' : STATUS_NAMES[word[2]];
}

/** One subtitle line as nodes; every word is a span carrying its number (data-k). */
export function renderLine(text, words, overrides, breaks = false) {
  const line = document.createDocumentFragment();
  const plain = value => {
    const parts = value.split('\n');
    parts.forEach((part, i) => {
      if (i) line.append(breaks ? document.createElement('br') : ' ');
      if (part) line.append(part);
    });
  };
  let cursor = 0;
  (words ?? []).forEach((word, k) => {
    const [start, end, , , ruby] = word;
    if (cursor < start) plain(text.slice(cursor, start));
    const span = document.createElement('span');
    span.className = `w ${statusOf(word, overrides)}`;
    span.dataset.k = k;
    if (ruby) {
      for (const [base, reading] of ruby) {
        if (!reading) { span.append(base); continue; }
        const node = document.createElement('ruby'), rt = document.createElement('rt');
        rt.textContent = reading;
        node.append(base, rt);
        span.append(node);
      }
    } else span.textContent = text.slice(start, end);
    line.append(span);
    cursor = end;
  });
  if (cursor < text.length) plain(text.slice(cursor));
  return line;
}

/** Counts over a whole track: each word form with its status, uses and first line. */
export function tally(lines, overrides) {
  const forms = new Map(), counts = { known: 0, learning: 0, new: 0, related: 0, unknown: 0 };
  lines.forEach((words, line) => {
    for (const word of words) {
      const status = statusOf(word, overrides);
      if (status === 'neutral') continue;
      counts[status]++;
      const entry = forms.get(word[3]);
      if (entry) entry.count++; else forms.set(word[3], { form: word[3], status, count: 1, line, card: word[5] });
    }
  });
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { counts, total, known: total ? counts.known / total : 0, forms: [...forms.values()] };
}

export const starsFor = rank => !rank ? 0 : rank <= 1500 ? 5 : rank <= 5000 ? 4 : rank <= 15000 ? 3 : rank <= 30000 ? 2 : 1;

export function stars(rank) {
  const count = starsFor(rank);
  return count ? el('span.stars', { title: `Frequency rank ${rank.toLocaleString()} in anime (Jiten)` }, '★'.repeat(count), el('i', {}, '★'.repeat(5 - count))) : null;
}
