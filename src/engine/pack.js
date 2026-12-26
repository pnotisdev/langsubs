// Reads the files tools/build-data.mjs writes: typed-array views on one buffer, so nothing is parsed or copied.
const TYPES = { Uint8Array, Uint16Array, Int16Array, Uint32Array, Int32Array };

export function readPack(buffer) {
  const length = new DataView(buffer).getUint32(0, true);
  const { meta, parts } = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length)));
  const views = {};
  for (const [name, [type, offset, size]] of Object.entries(parts)) {
    views[name] = new TYPES[type](buffer, 4 + length + offset, size);
  }
  return { meta, ...views };
}
