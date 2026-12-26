// Subtitle formats → cues: {start, end (ms), text, ruby: [[start, end, reading]] or undefined}, in time order.

const ZERO_WIDTH = /[\u200b-\u200f\u2060\ufeff]/g;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '' };
const decode = value => value.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (entity, decimal, hex, name) =>
  name ? NAMED[name] ?? entity : String.fromCodePoint(decimal ? Number(decimal) : parseInt(hex, 16)));

/** Trims a cue's text, keeping its ruby offsets right. */
function cue(start, end, text, ruby = []) {
  const lead = text.length - text.trimStart().length, trimmed = text.trim();
  const inside = ruby.map(([a, b, reading]) => [a - lead, b - lead, reading]).filter(([a, b]) => a >= 0 && b <= trimmed.length && b > a);
  return { start, end, text: trimmed, ...(inside.length && { ruby: inside }) };
}

/** Sorts, joins lines shown together, and drops empty and repeated cues. */
export function tidy(cues) {
  const result = [];
  for (const next of cues.filter(c => c.text && c.end > c.start).sort((a, b) => a.start - b.start)) {
    const last = result[result.length - 1];
    if (last && next.text === last.text && next.start <= last.end + 50) last.end = Math.max(last.end, next.end);
    else if (last && next.start - last.start < 50 && Math.abs(next.end - last.end) < 200) {
      const offset = last.text.length + 1;
      last.text += '\n' + next.text;
      if (next.ruby) last.ruby = [...(last.ruby ?? []), ...next.ruby.map(([a, b, reading]) => [a + offset, b + offset, reading])];
    } else result.push({ ...next });
  }
  return result;
}

export function parseYouTube(json, automatic) {
  const cues = [];
  for (const { tStartMs: start, dDurationMs: duration = 0, segs } of json.events ?? []) {
    if (!segs) continue;
    const text = segs.map(segment => segment.utf8 ?? '').join('').replace(ZERO_WIDTH, '');
    if (text.trim()) cues.push(cue(start, start + duration, text));
  }
  const result = tidy(cues);
  // Automatic captions roll: a line stays up while the next is spoken. Here each ends when the next starts.
  if (automatic) for (let i = 0; i + 1 < result.length; i++) result[i].end = Math.min(result[i].end, result[i + 1].start);
  return result;
}

const clock = value => value.split(':').reduce((total, part) => total * 60 + parseFloat(part.replace(',', '.')), 0) * 1000;

export function parseVtt(source) {
  const cues = [];
  for (const block of source.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n'), at = lines.findIndex(line => line.includes('-->'));
    if (at < 0) continue;
    const times = /((?:\d+:)?\d+:\d+[.,]\d+)\s*-->\s*((?:\d+:)?\d+:\d+[.,]\d+)/.exec(lines[at]);
    if (times) cues.push(cue(Math.round(clock(times[1])), Math.round(clock(times[2])), ...markup(lines.slice(at + 1).join('\n'))));
  }
  return tidy(cues);
}

/** Text and ruby of VTT cue markup. */
function markup(source) {
  const ruby = [];
  let text = '', base = 0, reading = null;
  for (const [, tag, chunk] of source.replace(ZERO_WIDTH, '').matchAll(/<([^>]*)>|([^<]+)/g)) {
    if (chunk !== undefined) {
      if (reading === null) text += decode(chunk); else reading += decode(chunk);
    } else if (/^ruby\b/.test(tag)) base = text.length;
    else if (/^rt\b/.test(tag)) reading = '';
    else if (tag === '/rt' || (tag === '/ruby' && reading !== null)) {
      ruby.push([base, text.length, reading.trim()]);
      base = text.length;
      reading = null;
    }
  }
  return [text, ruby];
}

function ttmlTime(value, { tickRate, frameRate }) {
  if (!value) return NaN;
  const offset = /^([\d.]+)(h|ms|m|s|t|f)$/.exec(value);
  if (offset) return Number(offset[1]) * { h: 3600000, m: 60000, s: 1000, ms: 1, t: 1000 / tickRate, f: 1000 / frameRate }[offset[2]];
  const parts = value.split(':');
  return parts.length === 4 ? clock(parts.slice(0, 3).join(':')) + Number(parts[3]) / frameRate * 1000 : clock(value);
}

/**
 * TTML, such as Netflix's IMSC 1.1: tick times, and furigana as nested spans whose styles say which
 * part is the base and which the reading. The files are machine-written XML, so tags are read in order.
 */
export function parseTtml(source) {
  const rates = { tickRate: 10_000_000, frameRate: 30 }, roles = {}, regions = {}, cues = [], stack = [];
  let line = null;
  const attributes = tag => Object.fromEntries(Array.from(tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g), m => [m[1], decode(m[2] ?? m[3])]));
  const finish = () => {
    cues.push({ ...cue(Math.round(line.start), Math.round(line.end), line.text.replace(/[ \t]*\n[ \t]*/g, '\n'), line.ruby), y: regions[line.region] ?? 0 });
    line = null;
  };
  for (const [, tag, chunk] of source.replace(/<!--.*?-->/gs, '').matchAll(/<([^>]*)>|([^<]+)/g)) {
    if (chunk !== undefined) {
      if (!line) continue;
      const role = stack.findLast(item => item.role)?.role, text = decode(chunk).replace(ZERO_WIDTH, '');
      if (role === 'delimiter') continue;
      if (role === 'text') { if (line.reading !== null) line.reading += text; } else if (text.trim() || !/\n/.test(text)) line.text += text;
      continue;
    }
    if (tag[0] === '?' || tag[0] === '!') continue;
    const name = /^\/?(?:[\w-]+:)?([\w-]+)/.exec(tag)?.[1];
    if (tag[0] === '/') {
      const item = stack.pop();
      if (item?.name === 'p' && line) finish();
      else if (item?.role === 'text' && line?.reading) {
        line.ruby.push([line.base, line.baseEnd, line.reading.trim()]);
        line.reading = null;
      } else if (item?.role === 'base' && line) line.baseEnd = line.text.length;
      continue;
    }
    const attrs = attributes(tag), closed = tag.endsWith('/');
    if (name === 'tt') {
      rates.frameRate = Number(attrs['ttp:frameRate']) || 30;
      rates.tickRate = Number(attrs['ttp:tickRate']) || rates.tickRate;
    } else if (name === 'style' && attrs['xml:id'] && attrs['tts:ruby']) roles[attrs['xml:id']] = attrs['tts:ruby'];
    else if (name === 'region' && attrs['xml:id']) regions[attrs['xml:id']] = parseFloat(attrs['tts:origin']?.split(/\s+/)[1]) || 0;
    else if (name === 'br' && line) line.text += '\n';
    if (closed) continue;
    const role = attrs['tts:ruby'] ?? attrs.style?.split(/\s+/).map(id => roles[id]).find(Boolean);
    stack.push({ name, role });
    if (name === 'p') {
      const start = ttmlTime(attrs.begin, rates);
      line = { start, end: attrs.end ? ttmlTime(attrs.end, rates) : start + ttmlTime(attrs.dur, rates), text: '', ruby: [], region: attrs.region, base: 0, baseEnd: 0, reading: null };
    } else if (line && role === 'base') line.base = line.baseEnd = line.text.length;
    else if (line && role === 'text') line.reading = '';
  }
  // Lines shown together are sometimes written bottom first; their regions give the reading order.
  cues.sort((a, b) => a.start - b.start || a.y - b.y);
  return tidy(cues).map(({ y, ...rest }) => rest);
}

export function parseSubtitles(source, automatic = false) {
  const head = source.trimStart();
  if (head[0] === '{') return parseYouTube(JSON.parse(head), automatic);
  if (head.startsWith('WEBVTT')) return parseVtt(source);
  if (head[0] === '<') return parseTtml(source);
  throw new Error('Unknown subtitle format');
}

/** Each translation goes to the line it overlaps most; returns one text (or "") per cue. */
export function alignTranslation(cues, translation) {
  const result = cues.map(() => []);
  let from = 0;
  for (const { start, end, text } of translation) {
    while (from < cues.length && cues[from].end <= start) from++;
    let best = -1, most = 0;
    for (let i = from; i < cues.length && cues[i].start < end; i++) {
      const overlap = Math.min(end, cues[i].end) - Math.max(start, cues[i].start);
      if (overlap > most) { most = overlap; best = i; }
    }
    if (best >= 0) result[best].push(text.replace(/\s*\n\s*/g, ' '));
  }
  return result.map(texts => texts.join(' '));
}
