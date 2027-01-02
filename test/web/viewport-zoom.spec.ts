import { test, expect, type Page } from '@playwright/test';

async function openImage(page: Page) {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles('test-samples/house.tif');
  await expect(page.locator('body')).toHaveClass(/ready/);
  const image = page.locator('body > canvas:not(.measure-overlay)').first();
  await expect(image).toHaveJSProperty('width', 512);
  return image;
}

test('the desktop status bar stays compact and clickable over a scrolled image', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openImage(page);
  const bar = page.locator('.web-bottom-bar');
  expect((await bar.boundingBox())!.height).toBe(28);
  await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 5 }, '*'));
  const zoom = page.locator('#web-status-zoom');
  await expect(zoom).toHaveText('500%');
  await page.evaluate(() => window.scrollTo(200, 200));
  expect((await bar.boundingBox())!.height).toBe(28);
  await zoom.click({ position: { x: 10, y: 22 } });
  await expect(page.locator('#web-control-popover')).toBeVisible();
});

test('a Safari trackpad pinch stays anchored when scroll offsets change', async ({ page }) => {
  const image = await openImage(page);
  const errors = await image.evaluate(async element => {
    const first = element.getBoundingClientRect();
    const x = first.left + first.width * 0.35, y = first.top + first.height * 0.4;
    const gesture = (type: string, scale: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      element.dispatchEvent(Object.assign(event, { scale, clientX: x + scrollX, clientY: y + scrollY }));
    };
    gesture('gesturestart', 1);
    const errors = [];
    for (const scale of [1.25, 2, 4, 8, 3, 1]) {
      gesture('gesturechange', scale);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const r = element.getBoundingClientRect();
      errors.push(Math.hypot(r.left + r.width * 0.35 - x, r.top + r.height * 0.4 - y));
    }
    gesture('gestureend', 1);
    return errors;
  });
  expect(Math.max(...errors)).toBeLessThan(1.5);
});

test.describe('phone viewport', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 720 } });
  test('a moving pinch keeps the same pixel under the fingers and leaves the page at 1x', async ({ page }) => {
    const image = await openImage(page);
    expect((await page.locator('.web-bottom-bar').boundingBox())!.height).toBe(55);
    const samples = await image.evaluate(async element => {
      const first = element.getBoundingClientRect();
      const u = (160 - first.x) / first.width, v = (310 - first.y) / first.height;
      const send = (type: string, data: object) => {
        const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), data);
        element.dispatchEvent(event);
        return event.defaultPrevented;
      };
      const fingers = (x: number, y: number, radius: number) => ({
        touches: [x - radius, x + radius].map(clientX => ({ clientX, clientY: y, target: element })),
      });
      send('touchstart', fingers(160, 310, 24));
      send('gesturestart', { scale: 1, clientX: 160, clientY: 310 });
      const frames = [];
      for (const [x, y, radius] of [[185, 338, 24], [181, 345, 43], [178, 358, 80], [190, 350, 140], [165, 303, 30]]) {
        const owned = send('touchmove', fingers(x, y, radius));
        // Safari also reports a gesture scale, which may lag behind the touches.
        send('gesturechange', { scale: radius / 28, clientX: x, clientY: y });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const r = element.getBoundingClientRect();
        frames.push({
          owned, error: Math.hypot(r.left + u * r.width - x, r.top + v * r.height - y),
          scaleError: Math.abs(r.width - first.width * radius / 24),
          pageScale: visualViewport!.scale, width: innerWidth,
          barWidth: document.querySelector('.web-bottom-bar')!.getBoundingClientRect().width,
        });
      }
      send('touchend', { touches: [] });
      send('gestureend', { scale: 1 });
      return frames;
    });
    for (const sample of samples) {
      expect(sample).toMatchObject({ owned: true, pageScale: 1, width: 390, barWidth: 390 });
      expect(sample.error).toBeLessThan(1.5);
      expect(sample.scaleError).toBeLessThan(1);
    }
  });
});
