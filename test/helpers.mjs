import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readPack } from '../src/engine/pack.js';
import { Tagger } from '../src/engine/tagger.js';

export const here = name => fileURLToPath(new URL(name, import.meta.url));

export function loadPack(name) {
  const data = fs.readFileSync(here(`../data/${name}`));
  return readPack(data.buffer.slice(data.byteOffset, data.byteOffset + data.length));
}

let tagger;
export const loadTagger = () => tagger ??= new Tagger(loadPack('unidic.bin'));
