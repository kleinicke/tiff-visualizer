import { expect, type Page } from '@playwright/test';
import path from 'node:path';

/** Shared helpers for end-to-end specs that drive the standalone viewer. */

export async function automation(page: Page, operation: string, args: Record<string, unknown> = {}) {
  return page.evaluate(({ operation, args }) => new Promise<Record<string, any>>((resolve, reject) => {
    const id = crypto.randomUUID();
    const receive = (event: Event) => {
      const message = (event as CustomEvent).detail;
      if (message.type === 'automationResult' && message.id === id) {
        clearTimeout(timer); window.removeEventListener('__testViewerMessage', receive);
        if (message.error) reject(new Error(message.error)); else resolve(message.result);
      }
    };
    const timer = setTimeout(() => { window.removeEventListener('__testViewerMessage', receive); reject(new Error(`No automation response to ${operation}`)); }, 20000);
    window.addEventListener('__testViewerMessage', receive);
    window.postMessage({ type: 'automationRequest', id, operation, args }, location.origin);
  }), { operation, args });
}

/** Exposes the viewer's host messages so the test can read automation replies. */
export async function captureViewerMessages(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, set(factory) {
      Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, value: () => {
        const api = factory();
        const post = api.postMessage;
        api.postMessage = (message: unknown) => {
          window.dispatchEvent(new CustomEvent('__testViewerMessage', { detail: message }));
          return post(message);
        };
        return api;
      } });
    } });
  });
}

/** Problems that mean the open did not work even if something was drawn. */
export function collectProblems(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    // The deployment's analytics script is not reachable from tests.
    if (/analytics|plausible|ERR_TUNNEL|ERR_NAME_NOT_RESOLVED|Failed to load resource/i.test(text)) return;
    problems.push(`console.error: ${text}`);
  });
  return problems;
}

/** Files other files refer to, which other hosts find in the folder. */
const BESIDE: Record<string, string[]> = {
  'test-samples/scientific/las-x-project/project.xlef':
    ['Metadata/Stack 1.xlif', 'Stack 1.lof'].map(name => `test-samples/scientific/las-x-project/${name}`),
};

/** Opens `file`, together with the other files it refers to. */
export async function openInViewer(page: Page, file: string) {
  const beside = BESIDE[file] ?? [];
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const started = Date.now();
  await page.locator('#web-file-input').setInputFiles([file, ...beside].map(name => path.resolve(name)));
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const inspect = await automation(page, 'inspect');
  return { inspect, elapsedMs: Date.now() - started };
}

