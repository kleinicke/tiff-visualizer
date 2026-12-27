import { expect, test } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * JPEG XR keeps alpha in a separate plane of the container, which the decoder
 * reads only when asked to; it used to come back as zero. Half-float pixel
 * formats were refused although the codec decodes them. Expected values are
 * imagecodecs' (jxrlib's) decode of the same files.
 */
const cases = [
  {
    file: 'test-samples/standalone_rgba8.jxr',
    pixels: [
      [0, 0, [0, 0, 255, 10]],
      [4, 0, [200, 0, 95, 58]],
      [2, 1, [100, 60, 175, 94]],
      [4, 3, [200, 180, 95, 238]],
    ],
  },
  {
    file: 'test-samples/standalone_rgba_f16.jxr',
    pixels: [
      [0, 0, [-1, 0, -0.125, 0]],
      [4, 0, [1, 0, 65504, 0.2105712890625]],
      [2, 1, [0, 0.25, -0.125, 0.368408203125]],
      [4, 3, [Infinity, 0.75, 65504, 1]],
    ],
  },
] as const;

for (const { file, pixels } of cases) {
  test(`${file.split('/').pop()} keeps its alpha plane and sample values`, async ({ page }) => {
    const problems = collectProblems(page);
    await captureViewerMessages(page);
    await openInViewer(page, file);
    for (const [x, y, expected] of pixels) {
      const { values } = await automation(page, 'pixel', { x, y });
      expect(values, `pixel ${x},${y}`).toEqual(expected);
    }
    expect(problems).toEqual([]);
  });
}
