// A new Anki note from the field templates in the settings: "{word}", "{audio}" and so on.

export const uses = (fields, key) => Object.values(fields).some(template => template.includes(`{${key}}`));
export const fill = (fields, values) => Object.fromEntries(Object.entries(fields).map(([name, template]) => [name, template.replace(/\{(\w+)\}/g, (whole, key) => values[key] ?? '')]));

const escapeHtml = value => value.replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]);
export const html = value => escapeHtml(value).replace(/\n/g, '<br>');

/** The sentence with the word in bold. */
export function sentence(text, [start, end]) {
  return `${html(text.slice(0, start))}<b>${html(text.slice(start, end))}</b>${html(text.slice(end))}`;
}

/** The same with readings as Anki's furigana filter takes them: " 心[こころ]から<b> 訴[うった]えれば</b>". */
export function sentenceFurigana(text, words, target) {
  let result = '', cursor = 0;
  for (const word of words) {
    const [start, end, , , ruby] = word, bold = start === target[0] && end === target[1];
    result += html(text.slice(cursor, start)) + (bold ? '<b>' : '');
    result += ruby ? ruby.map(([base, reading]) => reading ? ` ${html(base)}[${html(reading)}]` : html(base)).join('') : html(text.slice(start, end));
    if (bold) result += '</b>';
    cursor = end;
  }
  return (result + html(text.slice(cursor))).trim();
}

/** Everything about the word itself; the sound and picture are added once they are stored. */
export function noteValues({ form, reading, entry, text, words, word, translation }, { title, url }) {
  return {
    word: form, reading, frequency: String(entry.f ?? ''),
    meaning: !entry.s.length ? '' : `<ol>${entry.s.slice(0, 5).map(sense => `<li>${escapeHtml(sense.g.join('; '))}</li>`).join('')}</ol>`,
    sentence: sentence(text, word), furigana: sentenceFurigana(text, words, word),
    translation: html(translation ?? ''), title: escapeHtml(title), url: escapeHtml(url),
  };
}
