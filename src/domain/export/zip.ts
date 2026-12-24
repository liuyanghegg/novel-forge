/**
 * 最小 ZIP 写入器（仅 store，无压缩）：
 * epub 的规范只要求 mimetype 为第一个条目且不压缩，既然后续条目也走 store，
 * 就不引入压缩库——纯函数实现，浏览器/Node/RN 都能跑。
 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export type ZipEntry = { name: string; data: Uint8Array };

function writeU16(target: Uint8Array, offset: number, value: number) {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
}

function writeU32(target: Uint8Array, offset: number, value: number) {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

export function zipStore(entries: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const prepared = entries.map((entry) => {
    const name = encoder.encode(entry.name);
    return { name, data: entry.data, crc: crc32(entry.data), offset: 0 };
  });

  let total = 0;
  for (const item of prepared) total += 30 + item.name.length + item.data.length;
  const centralSize = prepared.reduce((sum, item) => sum + 46 + item.name.length, 0);
  const out = new Uint8Array(total + centralSize + 22);

  let cursor = 0;
  for (const item of prepared) {
    item.offset = cursor;
    writeU32(out, cursor, 0x04034b50);
    writeU16(out, cursor + 4, 20);
    writeU16(out, cursor + 6, 0);
    writeU16(out, cursor + 8, 0);
    writeU16(out, cursor + 10, 0);
    writeU16(out, cursor + 12, 0);
    writeU32(out, cursor + 14, item.crc);
    writeU32(out, cursor + 18, item.data.length);
    writeU32(out, cursor + 22, item.data.length);
    writeU16(out, cursor + 26, item.name.length);
    writeU16(out, cursor + 28, 0);
    out.set(item.name, cursor + 30);
    out.set(item.data, cursor + 30 + item.name.length);
    cursor += 30 + item.name.length + item.data.length;
  }

  const centralStart = cursor;
  for (const item of prepared) {
    writeU32(out, cursor, 0x02014b50);
    writeU16(out, cursor + 4, 20);
    writeU16(out, cursor + 6, 20);
    writeU16(out, cursor + 8, 0);
    writeU16(out, cursor + 10, 0);
    writeU16(out, cursor + 12, 0);
    writeU16(out, cursor + 14, 0);
    writeU32(out, cursor + 16, item.crc);
    writeU32(out, cursor + 20, item.data.length);
    writeU32(out, cursor + 24, item.data.length);
    writeU16(out, cursor + 28, item.name.length);
    writeU16(out, cursor + 30, 0);
    writeU16(out, cursor + 32, 0);
    writeU16(out, cursor + 34, 0);
    writeU16(out, cursor + 36, 0);
    writeU32(out, cursor + 38, 0);
    writeU32(out, cursor + 42, item.offset);
    out.set(item.name, cursor + 46);
    cursor += 46 + item.name.length;
  }

  writeU32(out, cursor, 0x06054b50);
  writeU16(out, cursor + 4, 0);
  writeU16(out, cursor + 6, 0);
  writeU16(out, cursor + 8, prepared.length);
  writeU16(out, cursor + 10, prepared.length);
  writeU32(out, cursor + 12, cursor - centralStart);
  writeU32(out, cursor + 16, centralStart);
  writeU16(out, cursor + 20, 0);

  return out;
}

/** 读 central directory 里的文件名列表（测试与自检用）。 */
export function listZipEntries(bytes: Uint8Array): string[] {
  const decoder = new TextDecoder();
  for (let i = bytes.length - 22; i >= 0; i -= 1) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      const count = bytes[i + 10] | (bytes[i + 11] << 8);
      const start = bytes[i + 16] | (bytes[i + 17] << 8) | (bytes[i + 18] << 16) | (bytes[i + 19] << 24);
      const names: string[] = [];
      let cursor = start;
      for (let n = 0; n < count; n += 1) {
        const nameLength = bytes[cursor + 28] | (bytes[cursor + 29] << 8);
        const extraLength = bytes[cursor + 30] | (bytes[cursor + 31] << 8);
        const commentLength = bytes[cursor + 32] | (bytes[cursor + 33] << 8);
        names.push(decoder.decode(bytes.slice(cursor + 46, cursor + 46 + nameLength)));
        cursor += 46 + nameLength + extraLength + commentLength;
      }
      return names;
    }
  }
  return [];
}