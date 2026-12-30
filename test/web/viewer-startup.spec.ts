import { expect, test } from '@playwright/test';
import path from 'node:path';

test('a local image selected while the viewer is starting opens exactly once', async ({ page }) => {
  await page.route('**/media/imagePreview.bundle.js', async route => {
    const response = await route.fetch();
    const hold = 'await new Promise(resolve => { window.resumeViewer = resolve; });\n';
    await route.fulfill({ response, body: hold + await response.text() });
  });
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).resumeViewer === 'function');
  await page.evaluate(() => {
    (window as any).opens = [];
    window.addEventListener('message', event => {
      if (event.data?.type === 'switchToImage') (window as any).opens.push(event.data.file.name);
    });
  });
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/bigtiff_u16.tif'));
  await expect(page.locator('body')).toHaveClass(/web-has-image/);
  // Drain any switch posted by the host before allowing the viewer to listen.
  await page.evaluate(() => new Promise<void>(resolve => {
    function resume(event: MessageEvent) {
      if (event.data !== 'resume-viewer') return;
      window.removeEventListener('message', resume);
      (window as any).resumeViewer();
      resolve();
    }
    window.addEventListener('message', resume);
    window.postMessage('resume-viewer', location.origin);
  }));
  await expect(page.locator('body')).toHaveClass(/ready/);
  expect(await page.evaluate(() => (window as any).opens)).toEqual(['bigtiff_u16.tif']);
});

test('a missing viewer module reports a startup error and offers a retry', async ({ page }) => {
  await page.route('**/media/imagePreview.bundle.js', route => route.abort('connectionreset'), { times: 1 });
  await page.goto('/');
  const error = page.getByRole('alert').filter({ hasText: 'Reload the page' });
  await expect(error).toBeVisible();
  await expect(error.getByRole('button', { name: 'Open another file' })).toBeHidden();
  await Promise.all([
    page.waitForEvent('load'),
    error.getByRole('button', { name: 'Reload' }).click(),
  ]);
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples/bigtiff_u16.tif'));
  await expect(page.locator('body')).toHaveClass(/ready/);
});
