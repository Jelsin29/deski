import { JSDOM } from 'jsdom';
import { onTestFinished } from 'vitest';

const GLOBALS = ['window', 'document', 'Node'];

/**
 * Creates a jsdom window for the running test and publishes it as the ambient
 * browser globals the renderer's element builder reads. When the test ends the
 * window is closed and the globals are removed again, whichever order several
 * windows of one test finish in.
 */
export function installDom(html = '<!doctype html><html><body><div id="app"></div></body></html>') {
  const { window } = new JSDOM(html, { url: 'http://localhost' });
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.Node = window.Node;
  onTestFinished(() => {
    if (globalThis.window === window) for (const name of GLOBALS) delete globalThis[name];
    window.close();
  });
  return window;
}
