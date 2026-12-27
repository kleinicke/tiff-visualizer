import { expect, test } from '@playwright/test';

/** A file that is not an image says what it is, instead of the decoder's puzzle. */
for (const [name, content, message] of [
  ['volume.npy', 'version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345678\n', /Git LFS pointer.*12\.3 MB.*git lfs pull/],
  ['photo.png', 'version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345678\n', /Git LFS pointer/],
  ['scan.tif', '<!DOCTYPE html><html><body>404</body></html>', /web page, not an image/],
  ['frame.fits', '%PDF-1.7 not an image', /is a PDF/],
  ['depth.exr', 'nothing known', /EXR/],
] as const) {
  test(`${name}: ${message.source}`, async ({ page }) => {
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) });
    await expect(page.locator('.image-load-error p')).toHaveText(message, { timeout: 20_000 });
  });
}
