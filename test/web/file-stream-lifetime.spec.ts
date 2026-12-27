import { expect, test } from '@playwright/test';
import { buildSync } from 'esbuild';

// A pending read promise does not keep its producer alive. Emulate a file
// whose bytes arrive only after a GC, without keeping the controller alive
// from the test itself. Exercise both BYOB and default readers.
for (const bytes of [true, false]) {
  test(`in-flight ${bytes ? 'byte' : 'default'} streams survive GC and release their readers`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'forces a collection through CDP');
    const cdp = await page.context().newCDPSession(page);
    const script = buildSync({
      entryPoints: ['media/modules/tiff-stream-prefix.ts'],
      bundle: true, globalName: 'prefix', format: 'iife', write: false,
    });
    await page.addScriptTag({ content: script.outputFiles[0].text });
    await page.evaluate(bytes => {
      const refs: WeakRef<ReadableStreamController<Uint8Array>>[] = [];
      const source = {
        size: 8,
        stream: () => new ReadableStream<Uint8Array>({
          type: bytes ? 'bytes' : undefined,
          start(controller) { refs.push(new WeakRef(controller)); },
        }),
      };
      const read = (window as any).prefix.readSourceStream(source, 4);
      Object.assign(window, { refs, read });
    }, bytes);
    const live = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      return page.evaluate(() => (window as any).refs.filter((r: WeakRef<object>) => r.deref()).length);
    };
    expect(await live()).toBe(4);
    expect(await page.evaluate(async () => {
      const { refs, read } = window as any;
      for (let i = refs.length - 1; i >= 0; i--) {
        const controller = refs[i].deref();
        controller.enqueue(Uint8Array.of(i * 2, i * 2 + 1));
        controller.close();
      }
      return Array.from(new Uint8Array(await read.done));
    })).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    await expect.poll(live).toBe(0);
  });
}
