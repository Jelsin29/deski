import { createApp } from './app.ts';
import { createDotView } from './features/dot/dot-view.ts';

const root = document.getElementById('app');
if (!root) throw new Error('Deski requires an #app root element.');
// The floating dot is a different surface of the same bundle: main tells the
// preload which window this is.
if (window.deski.windowMode === 'dot') {
  createDotView(root, window.deski, window.localStorage, window.navigator.languages);
} else {
  createApp(root, window.deski, window.localStorage);
}
