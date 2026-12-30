/** An uncompressed unsigned TIFF whose pages hold one value or ramp each. */
export function tiffStack(values: (number | ((x: number) => number))[], description = '', width = 40, height = 30, bits: 16 | 32 | (16 | 32)[] = 16): Buffer {
  const text = Buffer.from(description + '\0', 'latin1');
  const widths = values.map((_, page) => (Array.isArray(bits) ? bits[page] : bits) / 8);
  const entries = description ? 10 : 9;
  const ifdSize = 2 + entries * 12 + 4;
  const pagesSize = widths.reduce((total, bytes) => total + ifdSize + width * height * bytes, 0);
  const out = Buffer.alloc(8 + text.length + (text.length % 2) + pagesSize);
  out.write('II*\0', 0, 'latin1');
  text.copy(out, 8);
  const first = 8 + text.length + (text.length % 2);
  out.writeUInt32LE(first, 4);
  let at = first;
  values.forEach((value, page) => {
    const bytes = widths[page];
    const pixels = width * height * bytes;
    const pageSize = ifdSize + pixels;
    const tags: [number, number, number, number][] = [
      [256, 3, 1, width], [257, 3, 1, height], [258, 3, 1, bytes * 8], [259, 3, 1, 1], [262, 3, 1, 1],
      ...(description ? [[270, 2, text.length, 8] as [number, number, number, number]] : []),
      [273, 4, 1, at + ifdSize], [277, 3, 1, 1], [278, 3, 1, height], [279, 4, 1, pixels],
    ];
    out.writeUInt16LE(tags.length, at);
    tags.forEach(([tag, type, count, data], i) => {
      const entry = at + 2 + i * 12;
      out.writeUInt16LE(tag, entry); out.writeUInt16LE(type, entry + 2);
      out.writeUInt32LE(count, entry + 4); out.writeUInt32LE(data, entry + 8);
    });
    out.writeUInt32LE(page + 1 < values.length ? at + pageSize : 0, at + 2 + tags.length * 12);
    for (let i = 0; i < width * height; i++) { out.writeUIntLE(typeof value === 'number' ? value : value(i % width), at + ifdSize + i * bytes, bytes); }
    at += pageSize;
  });
  return out;
}
