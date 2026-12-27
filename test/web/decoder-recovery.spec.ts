import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const lerc = readFileSync(join(__dirname, '../../test-samples/lerc_masked_f32.tif'));

/** The file with an ImageWidth of four million, for which there is no data. */
function damaged() {
  const bytes = Buffer.from(lerc);
  const directory = bytes.readUInt32LE(4);
  for (let i = 0; i < bytes.readUInt16LE(directory); i++) {
    const at = directory + 2 + i * 12;
    if (bytes.readUInt16LE(at) !== 256) continue;
    bytes.writeUInt16LE(4, at + 2);
    bytes.writeUInt32LE(4_194_368, at + 8);
  }
  return bytes;
}

test('a damaged file does not cost the page its decoder or its memory', async ({ page }) => {
  // Without workers the page decodes everything itself.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Worker', { value: undefined });
    const memories: WebAssembly.Memory[] = (window as any).__memories = [];
    const note = (instance: WebAssembly.Instance) => {
      if (instance.exports.memory) memories.push(instance.exports.memory as WebAssembly.Memory);
      return instance;
    };
    const instantiate = WebAssembly.instantiate as any;
    (WebAssembly as any).instantiate = async (...args: unknown[]) => {
      const result = await instantiate(...args);
      note(result.instance ?? result);
      return result;
    };
    WebAssembly.Instance = new Proxy(WebAssembly.Instance, {
      construct: (target, args) => note(Reflect.construct(target, args)),
    });
  });
  const megabytes = () => page.evaluate(() => (window as any).__memories.map((memory: WebAssembly.Memory) => memory.buffer.byteLength >> 20));
  await page.goto('/');
  const open = (name: string, buffer: Buffer) =>
    page.locator('#web-file-input').setInputFiles({ name, mimeType: 'image/tiff', buffer });

  await open('damaged.tif', damaged());
  await expect(page.locator('body')).toContainText(/damaged\.tif/);
  await expect.poll(async () => (await megabytes()).some((size: number) => size > 64)).toBe(true);
  await open('healthy.tif', lerc);
  await expect(page.locator('body')).toHaveClass(/ready/);
  await expect(page.locator('body > canvas:not(.measure-overlay)').first()).toBeVisible();
  // Each instance that grew was followed by a fresh one.
  const sizes: number[] = await megabytes();
  const kept = sizes.filter((size, index) => size > 64 && !(sizes[index + 1] < 64));
  expect(kept, `memories in MB: ${sizes}`).toEqual([]);
});
