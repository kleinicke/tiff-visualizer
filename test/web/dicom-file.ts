/** Small DICOM files for browser tests. */

/** One explicit little-endian element. */
export function element(group: number, tag: number, vr: string, value: Buffer | string): Buffer {
  let bytes = typeof value === 'string' ? Buffer.from(value, 'latin1') : value;
  if (bytes.length % 2) bytes = Buffer.concat([bytes, Buffer.from(vr === 'UI' ? '\0' : ' ')]);
  const long = ['OB', 'OW'].includes(vr);
  const head = Buffer.alloc(long ? 12 : 8);
  head.writeUInt16LE(group, 0);
  head.writeUInt16LE(tag, 2);
  head.write(vr, 4, 'latin1');
  if (long) { head.writeUInt32LE(bytes.length, 8); } else { head.writeUInt16LE(bytes.length, 6); }
  return Buffer.concat([head, bytes]);
}
export const us = (value: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; };

/**
 * An uncompressed 40 x 30 DICOM image, every sample `value`: 16-bit gray, or
 * 8-bit colour for three values. `extra` elements lie between the image
 * description and the pixels, so their groups are 0028 to 7FDF; `before` them.
 */
export function dicomImage(value: number | [number, number, number], { before = [], extra = [] }: { before?: Buffer[], extra?: Buffer[] } = {}): Buffer {
  const [columns, rows] = [40, 30];
  const color = Array.isArray(value);
  const pixels = color ? Buffer.concat(Array(columns * rows).fill(Buffer.from(value)))
    : Buffer.concat(Array(columns * rows).fill(us(value)));
  const bits = color ? 8 : 16;
  const meta = element(0x0002, 0x0010, 'UI', '1.2.840.10008.1.2.1');
  const length = Buffer.alloc(4);
  length.writeUInt32LE(meta.length);
  return Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM'), element(0x0002, 0x0000, 'UL', length), meta, ...before,
    element(0x0028, 0x0002, 'US', us(color ? 3 : 1)), element(0x0028, 0x0004, 'CS', color ? 'RGB' : 'MONOCHROME2'),
    ...(color ? [element(0x0028, 0x0006, 'US', us(0))] : []),
    element(0x0028, 0x0010, 'US', us(rows)), element(0x0028, 0x0011, 'US', us(columns)),
    element(0x0028, 0x0100, 'US', us(bits)), element(0x0028, 0x0101, 'US', us(bits)),
    element(0x0028, 0x0102, 'US', us(bits - 1)), element(0x0028, 0x0103, 'US', us(0)),
    ...extra, element(0x7fe0, 0x0010, color ? 'OB' : 'OW', pixels),
  ]);
}
