// MeCab's Viterbi search over the packed UniDic, with the same results as MeCab/fugashi (see test/tagger.test.mjs).
// All working memory is typed arrays that are reused, so tagging a line allocates only its tokens.

const MISSING = 0xffffffff;
const MAX_GROUPING = 24;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class Tagger {
  constructor(pack) {
    Object.assign(this, pack);
    this.strings = new Map();
    // CharInfo bits: category mask (18), default category (8), length (4), group (1), invoke (1).
    this.space = this.chars[0x20];
    this.reserve(256, 4096);
  }

  reserve(length, nodes) {
    this.bytes = new Uint8Array(length * 3);
    this.charAt = new Uint32Array(length * 3 + 1);    // byte offset -> UTF-16 offset
    this.infoAt = new Uint32Array(length * 3 + 1);    // byte offset -> CharInfo of the character there
    this.widthAt = new Uint8Array(length * 3 + 1);
    this.endList = new Int32Array(length * 3 + 1);
    this.capacity = length;
    this.grow(nodes);
  }

  grow(nodes) {
    const copy = (Type, old) => { const next = new Type(nodes); if (old) next.set(old); return next; };
    this.nToken = copy(Int32Array, this.nToken);
    this.nStart = copy(Int32Array, this.nStart);
    this.nEnd = copy(Int32Array, this.nEnd);
    this.nTotal = copy(Float64Array, this.nTotal);
    this.nPrev = copy(Int32Array, this.nPrev);
    this.nNext = copy(Int32Array, this.nNext);   // list of nodes ending at the same place
    this.nUnknown = copy(Uint8Array, this.nUnknown);
    this.nodes = nodes;
  }

  string(index) {
    if (index === MISSING) return null;
    let value = this.strings.get(index);
    if (value === undefined) {
      value = decoder.decode(this.stringBytes.subarray(this.stringOffsets[index], this.stringOffsets[index + 1]));
      this.strings.set(index, value);
    }
    return value;
  }

  /** Tokens of text; whitespace separates words and belongs to none. */
  parse(text) {
    if (!text) return [];
    if (text.length > this.capacity) this.reserve(text.length * 2, this.nodes);
    const { bytes, charAt, infoAt, widthAt, endList, units, chars } = this;
    const size = encoder.encodeInto(text, bytes).written;
    for (let b = 0, c = 0; b < size;) {
      const first = bytes[b], width = first < 0x80 ? 1 : first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4;
      charAt[b] = c;
      widthAt[b] = width;
      infoAt[b] = chars[width === 4 ? 0 : text.charCodeAt(c)] ?? chars[0];
      b += width;
      c += width === 4 ? 2 : 1;
      charAt[b] = c;
    }
    endList.fill(-1, 0, size + 1);

    // Node 0 is the beginning of the sentence.
    this.count = 1;
    this.nTotal[0] = 0;
    this.nPrev[0] = this.nNext[0] = this.nToken[0] = -1;
    endList[0] = 0;

    for (let position = 0; position < size; position++) {
      if (endList[position] < 0) continue;
      let begin = position;
      while (begin < size && infoAt[begin] & this.space & 0x3ffff) begin += widthAt[begin];
      if (begin >= size) break;
      const firstNode = this.count, info = infoAt[begin];

      // Dictionary words starting here (Darts common prefix search).
      let b = units[0];
      for (let i = begin; ; i++) {
        const leaf = units[b * 2];
        if (units[b * 2 + 1] === b && leaf < 0) this.add(-leaf - 1, begin, i, 0);
        if (i >= size) break;
        const p = (b + bytes[i] + 1) * 2;
        if (units[p + 1] !== b) break;
        b = units[p];
      }

      // Unknown words: grouped by character class, or up to the class's length.
      if (this.count === firstNode || info >>> 31) {
        const group = this.unknown[(info >>> 18) & 0xff];
        const afterFirst = begin + widthAt[begin];
        let grouped = -1;
        if ((info >>> 30) & 1) {
          let end = afterFirst, length = 0, current = info;
          while (end < size && current & infoAt[end] & 0x3ffff) { current = infoAt[end]; end += widthAt[end]; length++; }
          if (length <= MAX_GROUPING) this.add(group, begin, end, 1);
          grouped = end;
        }
        let end = afterFirst;
        for (let i = 1; i <= ((info >>> 26) & 0xf); i++) {
          if (end > size) break;
          if (end === grouped) continue;
          this.add(group, begin, end, 1);
          if (end >= size || !(info & infoAt[end] & 0x3ffff)) break;
          end += widthAt[end];
        }
        if (this.count === firstNode) this.add(group, begin, afterFirst, 1);
      }
      this.connect(position, firstNode);
    }

    let last = size;
    while (endList[last] < 0) last--;
    // The end of the sentence connects like a word with context id 0 and no cost.
    const row = this.meta.bosLeft * this.meta.width;
    let best = -1, bestCost = Infinity;
    for (let node = endList[last]; node >= 0; node = this.nNext[node]) {
      const cost = this.nTotal[node] + this.matrix[row + (node ? this.right[this.nToken[node]] : this.meta.bosRight)];
      if (cost < bestCost) { bestCost = cost; best = node; }
    }
    const tokens = [];
    for (let node = best; node > 0; node = this.nPrev[node]) {
      const start = charAt[this.nStart[node]], end = charAt[this.nEnd[node]];
      tokens.push(new Token(this, this.nToken[node], text.slice(start, end), start, end, this.nUnknown[node] === 1));
    }
    return tokens.reverse();
  }

  add(group, start, end, unknown) {
    const first = group >>> 8, size = group & 0xff;
    if (this.count + size > this.nodes) this.grow(this.nodes * 2);
    for (let i = 0; i < size; i++) {
      const node = this.count++;
      this.nToken[node] = first + i;
      this.nStart[node] = start;
      this.nEnd[node] = end;
      this.nUnknown[node] = unknown;
    }
  }

  connect(position, firstNode) {
    const { matrix, left, right, cost, endList, nToken, nTotal, nPrev, nNext, nEnd } = this;
    const width = this.meta.width, bosRight = this.meta.bosRight;
    // Newest first, as in MeCab, so that ties are broken the same way.
    for (let node = this.count - 1; node >= firstNode; node--) {
      const token = nToken[node], row = left[token] * width;
      let best = -1, bestCost = Infinity;
      for (let before = endList[position]; before >= 0; before = nNext[before]) {
        const total = nTotal[before] + matrix[row + (before ? right[nToken[before]] : bosRight)];
        if (total < bestCost) { bestCost = total; best = before; }
      }
      nTotal[node] = bestCost + cost[token];
      nPrev[node] = best;
      nNext[node] = endList[nEnd[node]];
      endList[nEnd[node]] = node;
    }
  }
}

/** One word. Names follow UniDic; a feature UniDic marks "*" is null. */
class Token {
  constructor(tagger, id, surface, start, end, unknown) {
    this.tagger = tagger;
    this.id = id;
    this.surface = surface;
    this.start = start;
    this.end = end;
    this.unknown = unknown;
    const tag = tagger.meta.tags[tagger.tag[id]];
    this.pos1 = tag[0];
    this.pos2 = tag[1];
    this.pos3 = tag[2];
    this.pos4 = tag[3];
    this.cType = tag[4];
    this.cForm = tag[5];
  }

  get lForm() { return this.tagger.string(this.tagger.tokenStrings[this.id * 4]); }
  get lemma() { return this.tagger.string(this.tagger.tokenStrings[this.id * 4 + 1]); }
  get orthBase() { return this.tagger.string(this.tagger.tokenStrings[this.id * 4 + 2]); }
  get kana() { return this.tagger.string(this.tagger.tokenStrings[this.id * 4 + 3]); }
  get accent() { return this.tagger.meta.accents[this.tagger.accent[this.id]]; }
}
