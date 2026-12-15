import { expect, test } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * Chromium applies Exif orientation to JPEG and PNG but not to WebP, so a
 * WebP from a rotated camera showed sideways while the same JPEG stood
 * upright. The viewer reads the WebP's EXIF chunk and draws it upright. The
 * three files hold the same 5x3 pixels; expected values come from Pillow's
 * exif_transpose.
 */
const upright = [248, 194, 190];
const topRight = [5, 157, 159];
const bottomLeft = [8, 149, 14];

for (const [file, size, corner, corners] of [
  ['webp_exif_upright.webp', [5, 3], [4, 0], [upright, topRight]],
  // Orientation 2: mirrored left to right.
  ['webp_exif_mirror.webp', [5, 3], [4, 0], [topRight, upright]],
  // Orientation 6: rotate 90 degrees clockwise, so width and height swap.
  ['webp_exif_rotate90.webp', [3, 5], [2, 0], [bottomLeft, upright]],
] as const) {
  test(`${file} is shown the way its Exif orientation says`, async ({ page }) => {
    const problems = collectProblems(page);
    await captureViewerMessages(page);
    const { inspect } = await openInViewer(page, `test-samples/${file}`);
    expect([inspect.width, inspect.height]).toEqual(size);
    expect((await automation(page, 'pixel', { x: 0, y: 0 })).values).toEqual(corners[0]);
    expect((await automation(page, 'pixel', { x: corner[0], y: corner[1] })).values).toEqual(corners[1]);
    expect(problems).toEqual([]);
  });
}
