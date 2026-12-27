/** Small CZI files made for a test, uncompressed and Gray8 unless asked otherwise. */

export interface CziTestTile {
  x: number; y: number; width: number; height: number;
  /** Reduction of the stored pixels; 1 is full resolution. */
  factor?: number;
  /** Position on further axes, such as `{ S: 1 }`. */
  at?: Record<string, number>;
  /** One value for the tile; a pattern otherwise. */
  fill?: number;
}

export interface CziTestOptions {
  pixels?: 'Gray8' | 'Gray16' | 'Bgr24';
  /** The file's XML. */
  metadata?: string;
}
const PIXEL_TYPES = { Gray8: [0, 1], Gray16: [1, 2], Bgr24: [3, 3] } as const;

export function cziSegment(id: string, data: Buffer): Buffer {
  const header = Buffer.alloc(32);
  header.write(id, 0, 'ascii');
  header.writeBigInt64LE(BigInt(data.length), 16);
  header.writeBigInt64LE(BigInt(data.length), 24);
  return Buffer.concat([header, data]);
}

export function cziFile(tiles: CziTestTile[], { pixels: pixelType = 'Gray8', metadata }: CziTestOptions = {}): Buffer {
  const [typeId, pixelBytes] = PIXEL_TYPES[pixelType];
  let position = 32 + 512;
  const blocks: Buffer[] = [];
  const entries: Buffer[] = [];
  for (const { x, y, width, height, factor = 1, at = {}, fill } of tiles) {
    const storedW = Math.ceil(width / factor), storedH = Math.ceil(height / factor);
    const dims: [string, number, number, number][] = [['X', x, width, storedW], ['Y', y, height, storedH],
      ...Object.entries(at).map(([name, start]): [string, number, number, number] => [name, start, 1, 1])];
    const entry = Buffer.alloc(32 + dims.length * 20);
    entry.write('DV', 0, 'ascii');
    entry.writeInt32LE(typeId, 2);
    entry.writeBigInt64LE(BigInt(position), 6);
    entry.writeInt32LE(dims.length, 28);
    dims.forEach(([name, start, size, stored], i) => {
      entry.write(name, 32 + i * 20, 'ascii');
      entry.writeInt32LE(start, 36 + i * 20);
      entry.writeInt32LE(size, 40 + i * 20);
      entry.writeInt32LE(stored, 48 + i * 20);
    });
    const pixels = Buffer.alloc(storedW * storedH * pixelBytes, fill ?? 0);
    if (fill !== undefined && pixelType === 'Gray16') { for (let i = 0; i < pixels.length; i += 2) pixels.writeUInt16LE(fill, i); }
    if (fill === undefined) { for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 37 + factor * 50) & 255; }
    const fixed = Buffer.alloc(Math.max(256, 16 + entry.length));
    fixed.writeBigInt64LE(BigInt(pixels.length), 8);
    entry.copy(fixed, 16);
    const block = cziSegment('ZISRAWSUBBLOCK', Buffer.concat([fixed, pixels]));
    blocks.push(block);
    entries.push(entry);
    position += block.length;
  }
  const directoryHead = Buffer.alloc(128);
  directoryHead.writeInt32LE(entries.length, 0);
  const fileHeader = Buffer.alloc(512);
  fileHeader.writeInt32LE(1, 0);
  fileHeader.writeBigInt64LE(BigInt(position), 0x34);
  const directory = cziSegment('ZISRAWDIRECTORY', Buffer.concat([directoryHead, ...entries]));
  const parts: Buffer[] = [];
  if (metadata) {
    fileHeader.writeBigInt64LE(BigInt(position + directory.length), 0x3c);
    const xml = Buffer.from(metadata, 'utf8');
    const head = Buffer.alloc(256);
    head.writeInt32LE(xml.length, 0);
    parts.push(cziSegment('ZISRAWMETADATA', Buffer.concat([head, xml])));
  }
  return Buffer.concat([cziSegment('ZISRAWFILE', fileHeader), ...blocks, directory, ...parts]);
}
