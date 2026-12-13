/** Little-endian single-strip test image with a selectable sample type. */
export function scalarTiff(
  values: number[] | Uint8Array | Uint16Array | Float32Array,
  width: number, bits: number, sampleFormat: number, aligned = true,
): Uint8Array {
  const header = scalarTiffHeader(width, values.length / width, bits, sampleFormat, aligned);
  const offset = header.length;
  const bytes = new Uint8Array(offset + values.length * bits / 8);
  bytes.set(header);
  const view = new DataView(bytes.buffer);
  values.forEach((value, i) => {
    const at = offset + i * bits / 8;
    if (sampleFormat === 3) view.setFloat32(at, value, true);
    else if (bits === 32) view.setUint32(at, value, true);
    else if (bits === 16) view.setUint16(at, value, true);
    else view.setUint8(at, value);
  });
  return bytes;
}

/** Separate header so large regression files can use sparse storage. */
export function scalarTiffHeader(width: number, height: number, bits: number, sampleFormat: number, aligned = true) {
  const length = width * height * bits / 8;
  const tags = [
    [256, 4, width], [257, 4, height], [258, 3, bits], [259, 3, 1], [262, 3, 1],
    [273, 4, 0], [277, 3, 1], [278, 4, height], [279, 4, length], [339, 3, sampleFormat],
  ];
  const end = 8 + 2 + tags.length * 12 + 4;
  const offset = aligned ? Math.ceil(end / 4) * 4 : end;
  tags[5][2] = offset;
  const bytes = new Uint8Array(offset);
  const view = new DataView(bytes.buffer);
  bytes.set([73, 73, 42, 0, 8, 0, 0, 0]);
  view.setUint16(8, tags.length, true);
  tags.forEach(([tag, type, value], i) => {
    const at = 10 + i * 12;
    view.setUint16(at, tag, true);
    view.setUint16(at + 2, type, true);
    view.setUint32(at + 4, 1, true);
    view.setUint32(at + 8, value, true);
  });
  return bytes;
}
