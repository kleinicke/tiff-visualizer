import { test, expect, type Page } from '@playwright/test';

/**
 * The Metadata panel lists a DICOM file's whole header: the File Meta
 * Information group and the dataset, sequences as a collapsible tree,
 * private elements under their creator, and a filter across all of it.
 * A per-frame sequence of thousands of items stays responsive because the
 * list is virtualized.
 */

const FRAMES = 3000;
/** Longer than the 2,048 characters the header listing keeps per value. */
const LONG_COMMENT = `${'Long image comment. '.repeat(150)}END-OF-COMMENT`;

function element(group: number, tag: number, vr: string, value: Buffer): Buffer {
  const long = ['OB', 'OW', 'OF', 'SQ', 'UT', 'UN'].includes(vr);
  const head = Buffer.alloc(long ? 12 : 8);
  head.writeUInt16LE(group, 0);
  head.writeUInt16LE(tag, 2);
  head.write(vr, 4, 'latin1');
  if (long) { head.writeUInt32LE(value.length, 8); } else { head.writeUInt16LE(value.length, 6); }
  return Buffer.concat([head, value]);
}
function item(content: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt16LE(0xfffe, 0);
  head.writeUInt16LE(0xe000, 2);
  head.writeUInt32LE(content.length, 4);
  return Buffer.concat([head, content]);
}
const text = (value: string) => Buffer.from(value.length % 2 ? `${value} ` : value, 'latin1');
const uid = (value: string) => Buffer.from(value.length % 2 ? `${value}\0` : value, 'latin1');
const us = (value: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; };

function enhancedDicom(patient = 'Synthetic^Patient'): Buffer {
  const meta = Buffer.concat([
    element(0x0002, 0x0001, 'OB', Buffer.from([0, 1])),
    element(0x0002, 0x0010, 'UI', uid('1.2.840.10008.1.2.1')),
    element(0x0002, 0x0013, 'SH', text('METADATA_TEST')),
  ]);
  const groupLength = Buffer.alloc(4);
  groupLength.writeUInt32LE(meta.length);
  const perFrame: Buffer[] = [];
  for (let frame = 0; frame < FRAMES; frame++) {
    const position = element(0x0020, 0x0032, 'DS', text(`0\\0\\${frame * 2}`));
    perFrame.push(item(Buffer.concat([
      element(0x0020, 0x9113, 'SQ', item(position)),
      element(0x0021, 0x0010, 'LO', text('ACME FRAME INFO')),
      element(0x0021, 0x1001, 'LO', text(`frame-note-${frame}`)),
    ])));
  }
  return Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM', 'latin1'),
    element(0x0002, 0x0000, 'UL', groupLength), meta,
    element(0x0008, 0x0060, 'CS', text('MR')),
    element(0x0010, 0x0010, 'PN', text(patient)),
    element(0x0020, 0x4000, 'LT', text(LONG_COMMENT)),
    element(0x0028, 0x0002, 'US', us(1)),
    element(0x0028, 0x0004, 'CS', text('MONOCHROME2')),
    element(0x0028, 0x0010, 'US', us(4)),
    element(0x0028, 0x0011, 'US', us(4)),
    element(0x0028, 0x0100, 'US', us(16)),
    element(0x0028, 0x0101, 'US', us(16)),
    element(0x0028, 0x0102, 'US', us(15)),
    element(0x0028, 0x0103, 'US', us(0)),
    element(0x5200, 0x9230, 'SQ', Buffer.concat(perFrame)),
    element(0x7fe0, 0x0010, 'OW', Buffer.alloc(32)),
  ]);
}

async function openPanel(page: Page) {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'enhanced.dcm', mimeType: 'application/dicom', buffer: enhancedDicom() });
  await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
  await page.locator('body > canvas:not(.measure-overlay)').click({ button: 'right' });
  await page.getByText('Toggle Metadata Panel', { exact: true }).click();
  const panel = page.locator('.metadata-panel');
  await expect(panel).toBeVisible();
  return panel;
}

test('shows the File Meta group and the dataset as separate sections', async ({ page }) => {
  const panel = await openPanel(page);
  const meta = panel.locator('details', { has: page.locator('summary', { hasText: /^File Meta/ }) });
  await expect(meta.locator('summary')).toHaveText('File Meta (4)');
  await expect(meta.locator('.metadata-panel-row').filter({ hasText: '(0002,0010)' }))
    .toContainText('Explicit VR Little Endian');
  await expect(meta.locator('.metadata-panel-row').filter({ hasText: '(0002,0013)' })).toContainText('METADATA_TEST');
  const dataset = panel.locator('details', { has: page.locator('summary', { hasText: /^Dataset/ }) });
  await expect(dataset.locator('.metadata-panel-row').filter({ hasText: '(0010,0010)' })).toContainText('Synthetic^Patient');
});

test('browses a sequence of thousands of items without rendering them all', async ({ page }) => {
  const panel = await openPanel(page);
  const sequence = panel.locator('.tag-tree-row').filter({ hasText: '(5200,9230)' });
  await expect(sequence).toContainText(`${FRAMES} items`);
  await expect(sequence).toHaveAttribute('aria-expanded', 'false');
  await sequence.click();
  await expect(sequence).toHaveAttribute('aria-expanded', 'true');
  // 3,000 item rows are listed, but only the visible window is in the DOM.
  await expect(panel.locator('.tag-tree-row').filter({ hasText: 'Item 3000' })).toHaveCount(0);
  expect(await panel.locator('.tag-tree-row').count()).toBeLessThan(120);
  const viewport = panel.locator('.tag-tree-viewport');
  await viewport.evaluate((element: HTMLElement) => { element.scrollTop = element.scrollHeight; });
  await expect(panel.locator('.tag-tree-row').filter({ hasText: 'Item 3000' })).toBeVisible();

  const lastItem = panel.locator('.tag-tree-row').filter({ hasText: 'Item 3000' });
  await lastItem.click();
  const note = panel.locator('.tag-tree-row').filter({ hasText: 'frame-note-2999' });
  await expect(note).toContainText('Private tag [ACME FRAME INFO]');
  await expect(note).toHaveClass(/tag-tree-private/);
});

test('filters every section by name, tag number or value', async ({ page }) => {
  const panel = await openPanel(page);
  const search = panel.getByRole('searchbox', { name: 'Filter metadata' });

  await search.fill('frame-note-1234');
  const match = panel.locator('.tag-tree-row').filter({ hasText: 'frame-note-1234' });
  await expect(match).toBeVisible();
  // Ancestors stay in view for context.
  await expect(panel.locator('.tag-tree-row').filter({ hasText: 'Item 1235' })).toBeVisible();
  await expect(panel.locator('.tag-tree-row').filter({ hasText: '(5200,9230)' })).toBeVisible();
  await expect(panel.locator('summary', { hasText: /^Dataset/ })).toContainText('1 of');
  await expect(panel.locator('summary', { hasText: /^File Meta/ })).toHaveCount(0);

  await search.fill('(0002,0010)');
  await expect(panel.locator('summary', { hasText: /^File Meta/ })).toHaveText('File Meta (1 of 4)');

  await search.fill('patient');
  await expect(panel.locator('.tag-tree-row').filter({ hasText: "Patient's Name" })).toBeVisible();

  await search.fill('no such tag anywhere');
  await expect(panel.getByText('Nothing matches “no such tag anywhere”.')).toBeVisible();

  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(panel.locator('summary', { hasText: /^File Meta/ })).toHaveText('File Meta (4)');
});

test('opens a shortened value in full, wrapped and selectable', async ({ page }) => {
  const panel = await openPanel(page);
  await panel.getByRole('searchbox', { name: 'Filter metadata' }).fill('(0020,4000)');
  const row = panel.locator('.tag-tree-row').filter({ hasText: '(0020,4000)' });
  await expect(row).toContainText(`… (${LONG_COMMENT.length} bytes)`);
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  const detail = panel.locator('.tag-tree-detail-value');
  await expect(detail).toHaveText(LONG_COMMENT);
  expect(await detail.evaluate(element => getComputedStyle(element).whiteSpace)).toBe('pre-wrap');
  await row.press('Enter');
  await expect(detail).toHaveCount(0);
});

test('opens long File values in place too', async ({ page }) => {
  const panel = await openPanel(page);
  const row = panel.locator('details', { has: page.locator('summary', { hasText: /^File \(/ }) })
    .locator('.metadata-panel-row').filter({ hasText: 'transfer Syntax' });
  await row.click();
  await expect(panel.locator('.tag-tree-detail-value')).toHaveText('1.2.840.10008.1.2.1');
});

test('keeps the panel open for the next image', async ({ page }) => {
  const panel = await openPanel(page);
  await expect(panel.locator('.tag-tree-row').filter({ hasText: '(0010,0010)' })).toContainText('Synthetic^Patient');
  await page.locator('#web-file-input').setInputFiles({ name: 'second.dcm', mimeType: 'application/dicom', buffer: enhancedDicom('Second^Patient') });
  await expect(page.getByRole('tab', { name: 'second.dcm' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel).toBeVisible();
  await expect(panel.locator('summary', { hasText: /^File Meta/ })).toHaveText('File Meta (4)');
  await expect(panel.locator('.tag-tree-row').filter({ hasText: '(0010,0010)' })).toContainText('Second^Patient');
});

test('keeps the panel header clear of the frame slider in a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 700 });
  const frames = 3;
  const meta = Buffer.concat([
    element(0x0002, 0x0001, 'OB', Buffer.from([0, 1])),
    element(0x0002, 0x0010, 'UI', uid('1.2.840.10008.1.2.1')),
  ]);
  const groupLength = Buffer.alloc(4);
  groupLength.writeUInt32LE(meta.length);
  const multiFrame = Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM', 'latin1'),
    element(0x0002, 0x0000, 'UL', groupLength), meta,
    element(0x0028, 0x0002, 'US', us(1)),
    element(0x0028, 0x0004, 'CS', text('MONOCHROME2')),
    element(0x0028, 0x0008, 'IS', text(String(frames))),
    element(0x0028, 0x0010, 'US', us(16)),
    element(0x0028, 0x0011, 'US', us(16)),
    element(0x0028, 0x0100, 'US', us(16)),
    element(0x0028, 0x0101, 'US', us(16)),
    element(0x0028, 0x0102, 'US', us(15)),
    element(0x0028, 0x0103, 'US', us(0)),
    element(0x7fe0, 0x0010, 'OW', Buffer.alloc(16 * 16 * 2 * frames)),
  ]);
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name: 'frames.dcm', mimeType: 'application/dicom', buffer: multiFrame });
  await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
  const slider = page.locator('.nav-overlay');
  await expect(slider).toBeVisible();
  await page.locator('body > canvas:not(.measure-overlay)').click({ button: 'right', position: { x: 5, y: 5 } });
  await page.getByText('Toggle Metadata Panel', { exact: true }).click();
  const header = page.locator('.metadata-panel-header');
  await expect(header).toBeVisible();
  await expect.poll(async () => {
    const [a, b] = [await header.boundingBox(), await slider.boundingBox()];
    if (!a || !b) return -1;
    const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    return Math.max(0, width) * Math.max(0, height);
  }).toBe(0);
  // The panel still fits on screen below the slider.
  const panel = await page.locator('.metadata-panel').boundingBox();
  expect(panel!.y + panel!.height).toBeLessThanOrEqual(700);
});
