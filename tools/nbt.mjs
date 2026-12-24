// A small reader for Minecraft's binary NBT format (big-endian), enough for the item_bytes of
// Hypixel's auction API: a gzipped, base64-encoded compound. Longs become Numbers (prices and
// timestamps fit), arrays become plain arrays. Throws on malformed input.
import { gunzipSync } from 'node:zlib';

const MAX_DEPTH = 64;
/** The game's own limit for one item is 2 MiB. More is broken data or a small packet made to fill our memory. */
const MAX_BYTES = 2 * 1024 * 1024;

export function readNbt(buffer) {
  let pos = 0;
  const need = (n) => {
    if (pos + n > buffer.length) throw new Error('NBT ends early');
  };
  const u8 = () => { need(1); return buffer.readUInt8(pos++); };
  const i8 = () => { need(1); return buffer.readInt8(pos++); };
  const i16 = () => { need(2); const v = buffer.readInt16BE(pos); pos += 2; return v; };
  const u16 = () => { need(2); const v = buffer.readUInt16BE(pos); pos += 2; return v; };
  const i32 = () => { need(4); const v = buffer.readInt32BE(pos); pos += 4; return v; };
  const i64 = () => { need(8); const v = buffer.readBigInt64BE(pos); pos += 8; return Number(v); };
  const f32 = () => { need(4); const v = buffer.readFloatBE(pos); pos += 4; return v; };
  const f64 = () => { need(8); const v = buffer.readDoubleBE(pos); pos += 8; return v; };
  const str = () => { const n = u16(); need(n); const v = buffer.toString('utf8', pos, pos + n); pos += n; return v; };
  // Checked against what is left before anything is read, so a huge count in broken data costs nothing.
  const count = (bytesEach) => {
    const n = i32();
    if (n < 0) throw new Error('negative NBT length');
    need(n * bytesEach);
    return n;
  };

  function payload(type, depth) {
    if (depth > MAX_DEPTH) throw new Error('NBT nested too deep');
    switch (type) {
      case 1: return i8();
      case 2: return i16();
      case 3: return i32();
      case 4: return i64();
      case 5: return f32();
      case 6: return f64();
      case 7: { const n = count(1); const v = [...buffer.subarray(pos, pos + n)].map((b) => (b << 24) >> 24); pos += n; return v; }
      case 8: return str();
      case 9: {
        const inner = u8();
        const n = count(1); // every kind of entry takes at least one byte
        const list = [];
        for (let i = 0; i < n; i++) list.push(payload(inner, depth + 1));
        return list;
      }
      case 10: {
        const object = {};
        for (;;) {
          const t = u8();
          if (t === 0) return object;
          const name = str();
          const value = payload(t, depth + 1);
          // A plain assignment to this one name would swap the object's prototype and hide what is in it.
          if (name === '__proto__') Object.defineProperty(object, name, { value, enumerable: true, configurable: true, writable: true });
          else object[name] = value;
        }
      }
      case 11: { const n = count(4); const v = []; for (let i = 0; i < n; i++) v.push(i32()); return v; }
      case 12: { const n = count(8); const v = []; for (let i = 0; i < n; i++) v.push(i64()); return v; }
      default: throw new Error(`unknown NBT tag ${type}`);
    }
  }

  const type = u8();
  if (type !== 10) throw new Error('NBT root is not a compound');
  str(); // root name, usually empty
  return payload(10, 0);
}

/** The auction API's item_bytes: base64 of gzipped NBT. Throws when it unpacks to more than one item can hold. */
export function readItemBytes(base64) {
  return readNbt(gunzipSync(Buffer.from(base64, 'base64'), { maxOutputLength: MAX_BYTES }));
}
