import { expect, test, type Page } from '@playwright/test';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

const WIDTH = 32, HEIGHT = 24;

function utf16(text: string): Buffer { return Buffer.from(text, 'utf16le'); }
function int32(value: number): Buffer { const out = Buffer.alloc(4); out.writeInt32LE(value); return out; }

/** A LIF of 8-bit series; `planes[z]` fills one plane with one value, on a ramp. */
function lifFile(series: { name: string, planes: number[] }[]): Buffer {
  const element = ({ name, planes }: typeof series[number], index: number) => `<Element Name="${name}"><Data><Image><ImageDescription>`
    + '<Channels><ChannelDescription DataType="0" ChannelTag="0" Resolution="8" Min="0" Max="255" LUTName="Gray" BytesInc="0" BitInc="0"/></Channels>'
    + `<Dimensions><DimensionDescription DimID="1" NumberOfElements="${WIDTH}" Origin="0" Length="3e-06" Unit="m" BytesInc="1" BitInc="0"/>`
    + `<DimensionDescription DimID="2" NumberOfElements="${HEIGHT}" Origin="0" Length="2e-06" Unit="m" BytesInc="${WIDTH}" BitInc="0"/>`
    + (planes.length > 1 ? `<DimensionDescription DimID="3" NumberOfElements="${planes.length}" Origin="0" Length="1e-06" Unit="m" BytesInc="${WIDTH * HEIGHT}" BitInc="0"/>` : '')
    + `</Dimensions></ImageDescription></Image></Data><Memory Size="${planes.length * WIDTH * HEIGHT}" MemoryBlockID="Block${index}"/></Element>`;
  const xml = `<LMSDataContainerHeader Version="2"><Element Name="test.lif"><Children>${series.map(element).join('')}</Children></Element></LMSDataContainerHeader>`;
  const parts = [int32(0x70), int32(5 + xml.length * 2), Buffer.from([0x2a]), int32(xml.length), utf16(xml)];
  series.forEach(({ planes }, index) => {
    const name = `Block${index}`;
    const size = Buffer.alloc(8);
    size.writeBigInt64LE(BigInt(planes.length * WIDTH * HEIGHT));
    parts.push(int32(0x70), int32(14 + name.length * 2), Buffer.from([0x2a]), size, Buffer.from([0x2a]), int32(name.length), utf16(name));
    // The left half holds the plane's value and the right half nothing.
    for (const value of planes) { parts.push(Buffer.from(Array.from({ length: WIDTH * HEIGHT }, (_, i) => i % WIDTH < WIDTH / 2 ? value : 0))); }
  });
  return Buffer.concat(parts);
}

async function openLif(page: Page, buffer: Buffer): Promise<void> {
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles({ name: 'many.lif', mimeType: '', buffer });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}
const menu = (page: Page) => page.locator('body > canvas:not(.measure-overlay)').first().click({ button: 'right' });

test('every series of a LIF shows as a tile that opens it', async ({ page }) => {
  const problems = collectProblems(page);
  await openLif(page, lifFile(Array.from({ length: 40 }, (_, i) => ({ name: `Sample ${i + 1}`, planes: i === 2 ? [10, 200, 30] : [100 + i] }))));
  const panel = page.getByRole('region', { name: 'Series', exact: true });
  await expect(panel).toHaveCount(0);
  await menu(page);
  await page.getByRole('menuitem', { name: 'Overview of All Series…' }).click();
  const tiles = panel.locator('.series-tile');
  await expect(tiles).toHaveCount(40);
  await expect(tiles.nth(0)).toHaveClass(/current/);
  await expect(tiles.nth(2)).toContainText('Sample 3');
  await expect(tiles.nth(2)).toContainText('32 × 24 · Z 3');
  const halves = await tiles.nth(2).locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const { data } = canvas.getContext('2d')!.getImageData(0, 5, canvas.width, 1);
    return [data[4], data[(canvas.width - 2) * 4]];
  });
  expect(halves).toEqual([255, 0]);
  // Tiles out of view are not read until they scroll into it.
  await expect(tiles.nth(39).locator('canvas')).toHaveCount(0);
  await tiles.nth(39).scrollIntoViewIfNeeded();
  await expect(tiles.nth(39).locator('canvas')).toHaveCount(1);

  await tiles.nth(39).click();
  await expect(tiles.nth(39)).toHaveClass(/current/);
  await expect.poll(async () => (await automation(page, 'region', { x: 0, y: 0, width: 16, height: 24 }).catch(() => null))?.rows?.[0]?.mean).toBe(139);
  await expect(panel).toBeVisible();
  if (process.env.SHOT) { await page.screenshot({ path: process.env.SHOT }); }

  await panel.getByRole('button', { name: 'Close overview' }).click();
  await expect(panel).toBeHidden();
  expect(problems).toEqual([]);
});

test('a LIF with one series offers no overview', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, 'test-samples/scientific/synthetic-stack.lif');
  await menu(page);
  await expect(page.getByRole('menuitem', { name: /Maximum Projection/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Overview of All/ })).toHaveCount(0);
});
