// Packs UniDic, JMdict and a frequency list into the binary files the engine loads (data/).
//
//   node tools/build-data.mjs [unidic] [jmdict]
//
// Where the sources are is read from data-sources.json (see data-sources.example.json).
// Nothing here is lossy for the tokenizer: only entries MeCab could never choose are dropped.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { hash32 } from '../src/engine/hash.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, 'data');

function sources() {
  const file = path.join(ROOT, 'data-sources.json');
  if (!fs.existsSync(file)) {
    throw new Error('data-sources.json is missing: copy data-sources.example.json and fill in the paths');
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// ---- container -------------------------------------------------------------------------------
// u32 header length, JSON header {meta, parts: {name: [type, offset, length]}}, then aligned arrays.

function writePack(file, meta, parts) {
  const layout = {};
  let offset = 0;
  for (const [name, array] of Object.entries(parts)) {
    offset = Math.ceil(offset / 8) * 8;
    layout[name] = [array.constructor === Buffer ? 'Uint8Array' : array.constructor.name, offset, array.length];
    offset += array.byteLength;
  }
  let header = Buffer.from(JSON.stringify({ meta, parts: layout }));
  header = Buffer.concat([header, Buffer.alloc((8 - ((header.length + 4) % 8)) % 8, 32)]);
  const out = Buffer.alloc(4 + header.length + offset);
  out.writeUInt32LE(header.length, 0);
  header.copy(out, 4);
  for (const [name, array] of Object.entries(parts)) {
    Buffer.from(array.buffer, array.byteOffset, array.byteLength).copy(out, 4 + header.length + layout[name][1]);
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, file), out);
  console.log(`${file}: ${(out.length / 1e6).toFixed(1)} MB`);
}

function stringPool(strings) {
  const encoded = strings.map(value => Buffer.from(value, 'utf8'));
  const offsets = new Uint32Array(strings.length + 1);
  encoded.forEach((value, i) => { offsets[i + 1] = offsets[i] + value.length; });
  return { bytes: Buffer.concat(encoded), offsets };
}

// ---- UniDic ----------------------------------------------------------------------------------

function splitCsv(line) {
  if (!line.includes('"')) return line.split(',');
  const fields = [];
  let field = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { fields.push(field); field = ''; } else field += c;
  }
  fields.push(field);
  return fields;
}

const TAG_FIELDS = 6; // pos1..pos4, cType, cForm
const STRING_FIELDS = [6, 7, 10, 17]; // lForm, lemma, orthBase, kana
const ACCENT_FIELD = 23; // aType

function readDictionary(file) {
  const data = fs.readFileSync(file);
  const u32 = i => data.readUInt32LE(i * 4);
  const [lexSize, daSize, tokenSize] = [u32(3), u32(6), u32(7)];
  const daStart = 72, tokenStart = daStart + daSize, featureStart = tokenStart + tokenSize;
  if (tokenSize / 16 !== lexSize) throw new Error(`${file} is not a MeCab 0.996 dictionary`);
  const units = new Int32Array(daSize / 4);
  Buffer.from(units.buffer).set(data.subarray(daStart, tokenStart));
  return {
    size: lexSize, units,
    token(i) {
      const at = tokenStart + i * 16;
      return { left: data.readUInt16LE(at), right: data.readUInt16LE(at + 2), cost: data.readInt16LE(at + 6), feature: data.readUInt32LE(at + 8) };
    },
    feature(offset) {
      const start = featureStart + offset;
      return splitCsv(data.toString('utf8', start, data.indexOf(0, start)));
    },
  };
}

// Many connection ids behave identically; equal rows and columns are stored once.
function packMatrix(file) {
  const data = fs.readFileSync(file);
  const lsize = data.readUInt16LE(0), rsize = data.readUInt16LE(2);
  const matrix = new Int16Array(lsize * rsize);
  Buffer.from(matrix.buffer).set(data.subarray(4));

  function unique(count, vector) {
    const seen = new Map(), ids = new Uint16Array(count), kept = [];
    for (let i = 0; i < count; i++) {
      const key = vector(i).toString('latin1');
      if (!seen.has(key)) { seen.set(key, kept.length); kept.push(i); }
      ids[i] = seen.get(key);
    }
    return { ids, kept };
  }
  const rows = unique(rsize, r => Buffer.from(matrix.buffer, r * lsize * 2, lsize * 2));
  const column = new Int16Array(rows.kept.length), columnBytes = Buffer.from(column.buffer);
  const cols = unique(lsize, c => {
    for (let i = 0; i < column.length; i++) column[i] = matrix[rows.kept[i] * lsize + c];
    return columnBytes;
  });
  const packed = new Int16Array(rows.kept.length * cols.kept.length);
  let at = 0;
  for (const r of rows.kept) for (const c of cols.kept) packed[at++] = matrix[r * lsize + c];
  return { packed, width: cols.kept.length, leftIds: rows.ids, rightIds: cols.ids };
}

function buildUnidic(dir) {
  const matrix = packMatrix(path.join(dir, 'matrix.bin'));
  const strings = new Map([['', 0]]);   // index 0: '' ; "missing" is 0xffffffff
  const tags = new Map(), accents = new Map([['', 0]]);
  const intern = (map, value) => { if (!map.has(value)) map.set(value, map.size); return map.get(value); };
  const out = { left: [], right: [], cost: [], tag: [], accent: [], strings: [] };

  function add(token, feature) {
    out.left.push(matrix.leftIds[token.left]);
    out.right.push(matrix.rightIds[token.right]);
    out.cost.push(token.cost);
    out.tag.push(intern(tags, JSON.stringify(Array.from({ length: TAG_FIELDS }, (_, i) => feature[i] === undefined || feature[i] === '*' ? null : feature[i]))));
    const accent = feature[ACCENT_FIELD];
    out.accent.push(intern(accents, accent && accent !== '*' ? accent : ''));
    for (const i of STRING_FIELDS) {
      const value = feature[i];
      out.strings.push(value === undefined || value === '*' ? 0xffffffff : intern(strings, value));
    }
  }

  // Of tokens with the same surface and connections MeCab can only pick the cheapest (the first, if equal).
  function addGroup(dictionary, first, count) {
    const best = new Map();
    for (let i = first; i < first + count; i++) {
      const token = dictionary.token(i), key = `${matrix.leftIds[token.left]} ${matrix.rightIds[token.right]}`;
      if (!best.has(key) || token.cost < best.get(key).cost) best.set(key, { ...token, order: i });
    }
    const start = out.cost.length;
    for (const token of [...best.values()].sort((a, b) => a.order - b.order)) add(token, dictionary.feature(token.feature));
    return (start << 8) | (out.cost.length - start);
  }

  const system = readDictionary(path.join(dir, 'sys.dic'));
  for (let i = 0; i < system.units.length; i += 2) {
    if (system.units[i] >= 0) continue;
    const value = -system.units[i] - 1;
    system.units[i] = -addGroup(system, value >>> 8, value & 0xff) - 1;
  }

  const char = fs.readFileSync(path.join(dir, 'char.bin'));
  const categories = Array.from({ length: char.readUInt32LE(0) }, (_, i) => char.toString('latin1', 4 + i * 32, 36 + i * 32).replace(/\0.*$/s, ''));
  const chars = new Uint32Array(0xffff);
  Buffer.from(chars.buffer).set(char.subarray(4 + categories.length * 32));

  // Tokens for unknown words, by character category.
  const unknown = readDictionary(path.join(dir, 'unk.dic'));
  const unknownGroups = new Uint32Array(categories.length);
  categories.forEach((name, i) => {
    let b = unknown.units[0];
    for (const byte of Buffer.from(name)) {
      const p = (b + byte + 1) * 2;
      if (unknown.units[p + 1] !== b) throw new Error(`No unknown-word entry for ${name}`);
      b = unknown.units[p];
    }
    const value = -unknown.units[b * 2] - 1;
    unknownGroups[i] = addGroup(unknown, value >>> 8, value & 0xff);
  });

  const pool = stringPool([...strings.keys()]);
  console.log(`UniDic: ${system.size} entries, ${out.cost.length} kept; matrix ${matrix.packed.length / matrix.width}×${matrix.width}`);
  writePack('unidic.bin', { width: matrix.width, bosLeft: matrix.leftIds[0], bosRight: matrix.rightIds[0], tags: [...tags.keys()].map(JSON.parse), accents: [...accents.keys()] }, {
    matrix: matrix.packed, units: system.units, tokenStrings: Uint32Array.from(out.strings), chars, unknown: unknownGroups,
    stringOffsets: pool.offsets, left: Uint16Array.from(out.left), right: Uint16Array.from(out.right),
    cost: Int16Array.from(out.cost), tag: Uint16Array.from(out.tag), accent: Uint16Array.from(out.accent), stringBytes: pool.bytes,
  });
}

// ---- JMdict ----------------------------------------------------------------------------------

function unzip(file, wanted) {
  const data = fs.readFileSync(file);
  let end = data.length - 22;
  while (end >= 0 && data.readUInt32LE(end) !== 0x06054b50) end--;
  const result = [];
  let at = data.readUInt32LE(end + 16);
  for (let i = data.readUInt16LE(end + 10); i > 0; i--) {
    const [method, size, nameLength, extra, comment, local] = [data.readUInt16LE(at + 10), data.readUInt32LE(at + 20), data.readUInt16LE(at + 28), data.readUInt16LE(at + 30), data.readUInt16LE(at + 32), data.readUInt32LE(at + 42)];
    if (wanted.test(data.toString('utf8', at + 46, at + 46 + nameLength))) {
      const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
      const body = data.subarray(start, start + size);
      result.push(method ? zlib.inflateRawSync(body) : body);
    }
    at += 46 + nameLength + extra + comment;
  }
  return result;
}

const KATAKANA_TO_HIRAGANA = value => value.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));

// Ranks from a Yomitan frequency dictionary: "掘る|ほる" for a spelling with its reading, "ほる" for kana alone.
function readFrequency(file) {
  const ranks = new Map();
  if (!file) return ranks;
  for (const bank of unzip(file, /term_meta_bank/)) {
    for (const [term, kind, data] of JSON.parse(bank)) {
      if (kind !== 'freq') continue;
      const reading = data?.reading, value = data?.frequency ?? data;
      const rank = typeof value === 'number' ? value : value?.value;
      const key = reading ? `${term}|${KATAKANA_TO_HIRAGANA(reading)}` : term;
      if (Number.isFinite(rank) && !(ranks.get(key) <= rank)) ranks.set(key, rank);
    }
  }
  return ranks;
}

const XML = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': "'" };
const unescapeXml = value => value.replace(/&(?:lt|gt|amp|quot|apos);/g, entity => XML[entity]);
const all = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}(?: [^>]*)?>([^<]*)</${tag}>`, 'g'))].map(match => unescapeXml(match[1]));
const codes = (xml, tag) => all(xml, tag).map(value => value.replace(/^&|;$/g, ''));
const HIDDEN = new Set(['sK', 'sk']); // search-only spellings: found by lookups, never shown first

function buildJmdict(file, frequencyFile) {
  const xml = fs.readFileSync(file, 'utf8');
  const labels = Object.fromEntries([...xml.slice(0, xml.indexOf('<JMdict>')).matchAll(/<!ENTITY (\S+) "([^"]*)">/g)].map(m => [m[1], m[2]]));
  const ranks = readFrequency(frequencyFile);
  const entries = [], pairs = [];
  for (let at = xml.indexOf('<entry>'); at >= 0;) {
    const stop = xml.indexOf('</entry>', at), body = xml.slice(at, stop);
    at = xml.indexOf('<entry>', stop);
    const kanji = [], readings = [];
    let common = 0;
    for (const [, element] of body.matchAll(/<k_ele>(.*?)<\/k_ele>/gs)) {
      const hidden = codes(element, 'ke_inf').some(code => HIDDEN.has(code));
      if (/<ke_pri>(?:ichi1|news1|spec1|spec2|gai1)</.test(element)) common = 1;
      kanji.push(hidden ? [all(element, 'keb')[0], 1] : [all(element, 'keb')[0]]);
    }
    for (const [, element] of body.matchAll(/<r_ele>(.*?)<\/r_ele>/gs)) {
      const hidden = codes(element, 're_inf').some(code => HIDDEN.has(code)), only = all(element, 're_restr');
      if (/<re_pri>(?:ichi1|news1|spec1|spec2|gai1)</.test(element)) common = 1;
      const reading = [all(element, 'reb')[0]];
      if (hidden || only.length) reading.push(hidden ? 1 : 0);
      if (only.length) reading.push(only);
      readings.push(reading);
    }
    let pos = [];
    const senses = [];
    for (const [, sense] of body.matchAll(/<sense>(.*?)<\/sense>/gs)) {
      pos = codes(sense, 'pos').length ? codes(sense, 'pos') : pos; // an empty list repeats the previous sense's
      const glosses = [...sense.matchAll(/<gloss([^>]*)>([^<]*)<\/gloss>/g)].filter(m => !/xml:lang="(?!eng)/.test(m[1])).map(m => unescapeXml(m[2]));
      if (!glosses.length) continue;
      const item = { p: pos, g: glosses }, tags = [...codes(sense, 'misc'), ...codes(sense, 'field'), ...codes(sense, 'dial')];
      const only = [...all(sense, 'stagk'), ...all(sense, 'stagr')], info = all(sense, 's_inf');
      if (tags.length) item.t = tags;
      if (only.length) item.o = only;
      if (info.length) item.i = info.join('; ');
      senses.push(item);
    }
    if (!senses.length) continue;
    let rank = Infinity;
    for (const [reading, , only] of readings) {
      const kana = KATAKANA_TO_HIRAGANA(reading);
      for (const [form] of kanji) if (!only || only.includes(form)) rank = Math.min(rank, ranks.get(`${form}|${kana}`) ?? Infinity);
      if (!kanji.length || senses[0].t?.includes('uk')) rank = Math.min(rank, ranks.get(reading) ?? Infinity);
    }
    const entry = { k: kanji, r: readings, s: senses };
    if (common) entry.c = 1;
    if (rank < Infinity) entry.f = rank;
    for (const form of new Set([...kanji.map(k => k[0]), ...readings.map(r => r[0]), ...readings.map(r => KATAKANA_TO_HIRAGANA(r[0]))])) {
      pairs.push([hash32(form), entries.length]);
    }
    entries.push(JSON.stringify(entry));
  }
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const pool = stringPool(entries);
  const date = /JMdict created: ([\d-]+)/.exec(xml)?.[1];
  console.log(`JMdict ${date}: ${entries.length} entries, ${pairs.length} spellings, ${ranks.size} frequencies`);
  writePack('jmdict.bin', { date, labels }, {
    hashes: Uint32Array.from(pairs, pair => pair[0]), ids: Uint32Array.from(pairs, pair => pair[1]), offsets: pool.offsets, bytes: pool.bytes,
  });
}

const wanted = process.argv.slice(2), config = sources();
const resolve = value => value && path.resolve(ROOT, value);
if (!wanted.length || wanted.includes('unidic')) buildUnidic(resolve(config.unidic));
if (!wanted.length || wanted.includes('jmdict')) buildJmdict(resolve(config.jmdict), resolve(config.frequency));
