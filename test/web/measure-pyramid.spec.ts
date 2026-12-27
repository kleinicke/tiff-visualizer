import { test, expect, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

const TILE = 256, REDUCTIONS = [1, 4, 16];
/** The sample of the full image at a pixel. */
const sample = (x: number, y: number) => ((x & ~15) + (y & ~15)) / 16 % 256;

/** An OME-TIFF with stored levels at 0.25 µm per pixel. Every tile of a level is the same block. */
function writePyramid(file: string, width: number, height: number): void {
  const parts: Buffer[] = [Buffer.alloc(8)];
  let end = 8;
  const put = (bytes: Buffer) => { const at = end; const padded = Buffer.concat([bytes, Buffer.alloc(bytes.length & 1)]); parts.push(padded); end += padded.length; return at; };
  const ome = Buffer.from('<?xml version="1.0"?><OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06"><Image ID="Image:0"><Pixels ID="Pixels:0" '
    + `DimensionOrder="XYCZT" Type="uint8" SizeX="${width}" SizeY="${height}" SizeC="1" SizeZ="1" SizeT="1" PhysicalSizeX="0.25" PhysicalSizeY="0.25" PhysicalSizeXUnit="µm" PhysicalSizeYUnit="µm">`
    + '<Channel ID="Channel:0:0" SamplesPerPixel="1"/><TiffData/></Pixels></Image></OME>\0');
  const directory = (reduction: number, subIfds: number[]) => {
    const w = Math.ceil(width / reduction), h = Math.ceil(height / reduction);
    const tiles = Math.ceil(w / TILE) * Math.ceil(h / TILE);
    const block = put(Buffer.from(Uint8Array.from({ length: TILE * TILE }, (_, i) => sample((i % TILE) * reduction, Math.floor(i / TILE) * reduction))));
    const offsets = Buffer.alloc(tiles * 4), counts = Buffer.alloc(tiles * 4), levels = Buffer.alloc(subIfds.length * 4);
    for (let i = 0; i < tiles; i++) { offsets.writeUInt32LE(block, i * 4); counts.writeUInt32LE(TILE * TILE, i * 4); }
    subIfds.forEach((at, i) => levels.writeUInt32LE(at, i * 4));
    const tags: [number, number, number, number][] = [
      [254, 4, 1, reduction > 1 ? 1 : 0], [256, 4, 1, w], [257, 4, 1, h], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 1],
      ...(reduction === 1 ? [[270, 2, ome.length, put(ome)] as [number, number, number, number]] : []),
      [277, 3, 1, 1], [322, 4, 1, TILE], [323, 4, 1, TILE], [324, 4, tiles, put(offsets)], [325, 4, tiles, put(counts)],
      ...(subIfds.length ? [[330, 4, subIfds.length, put(levels)] as [number, number, number, number]] : []),
    ];
    const ifd = Buffer.alloc(2 + tags.length * 12 + 4);
    ifd.writeUInt16LE(tags.length, 0);
    tags.forEach(([tag, type, count, value], i) => {
      const at = 2 + i * 12;
      ifd.writeUInt16LE(tag, at); ifd.writeUInt16LE(type, at + 2); ifd.writeUInt32LE(count, at + 4); ifd.writeUInt32LE(value, at + 8);
    });
    return put(ifd);
  };
  const first = directory(1, REDUCTIONS.slice(1).map(reduction => directory(reduction, [])));
  parts[0].write('II'); parts[0].writeUInt16LE(42, 2); parts[0].writeUInt32LE(first, 4);
  writeFileSync(file, Buffer.concat(parts));
}

/** The image on screen, in CSS pixels. */
const shown = (page: Page) => page.evaluate(() => {
  const box = document.querySelector('.pyramid-scene')!.getBoundingClientRect();
  return { x: box.x, y: box.y, width: box.width, height: box.height };
});

for (const [name, width, height] of [['45 megapixels', 7000, 6500], ['63 megapixels', 9000, 7000]] as const) {
  test(`a pyramid of ${name} is measured in pixels of the whole image`, async ({ page }, testInfo) => {
    const file = testInfo.outputPath('slide.ome.tif');
    writePyramid(file, width, height);
    await captureViewerMessages(page);
    const problems = collectProblems(page);
    const { inspect } = await openInViewer(page, file);
    expect(inspect).toMatchObject({ fullWidth: width, fullHeight: height });
    expect(inspect.width).toBeLessThan(width);

    const reduction = width / inspect.width;
    const { rows, calibration } = await automation(page, 'region', { x: 40, y: 30, width: 100, height: 50 });
    expect(calibration).toMatchObject({ pixelWidth: 0.25, unit: 'µm', origin: 'ome' });
    const x = 40 * reduction, y = 30 * reduction, w = 100 * reduction, h = 50 * reduction;
    let sum = 0;
    for (let row = 0; row < h; row++) { for (let column = 0; column < w; column++) { sum += sample((x + column) % TILE, (y + row) % TILE); } }
    expect(rows[0]).toMatchObject({ pixelCount: w * h, width: w / 4, height: h / 4, bx: x / 4, by: y / 4 });
    expect(rows[0].mean).toBeCloseTo(sum / (w * h), 6);
    expect(rows[0].intensityReduction).toBeUndefined();

    // A region too large to read is measured on the level on screen, and says so.
    const whole = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
    expect(whole.rows[0]).toMatchObject({ pixelCount: width * height, width: width / 4, height: height / 4, intensityReduction: reduction });

    // A line drawn by hand has the length of the stored pixels, before and after zooming.
    await page.evaluate(() => window.postMessage({ type: 'toggleMeasure' }, '*'));
    await page.locator('.measure-tool', { hasText: /^Line/ }).first().click();
    const draw = async () => {
      const box = await shown(page);
      const view = page.viewportSize()!;
      const from = { x: Math.max(box.x, 0) + 60, y: view.height / 2 }, to = { x: from.x + 200, y: from.y };
      await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up();
      const measured = await automation(page, 'measurements');
      const line = measured.rows.filter((row: any) => row.roiKind === 'line').at(-1);
      expect(line.length).toBeCloseTo(200 / box.width * width / 4, 0);
      return line;
    };
    const before = await draw();
    await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 0.5 }, '*'));
    await expect.poll(async () => Math.round((await shown(page)).width)).toBe(width / 2);
    await draw();
    const kept = (await automation(page, 'measurements')).rows.find((row: any) => row.roiId === before.roiId);
    expect(kept.length).toBeCloseTo(before.length, 6);
    await page.screenshot({ path: testInfo.outputPath('measured.png') });
    expect(problems).toEqual([]);
  });
}
