import assert from 'node:assert/strict';
import { test } from 'vitest';
import { providerOption } from '../src/renderer/features/settings/providers.ts';
import { loadPanelOpaque, savePanelOpaque } from '../src/renderer/features/settings/panel-opacity.ts';
import { loadThemePreference, resolveTheme, saveThemePreference } from '../src/renderer/features/settings/theme.ts';

test('persists the theme preference and falls back to system', () => {
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };

  assert.equal(loadThemePreference(storage), 'system');
  saveThemePreference(storage, 'dark');
  assert.equal(loadThemePreference(storage), 'dark');
  data.set('deski.theme', 'neon');
  assert.equal(loadThemePreference(storage), 'system');
});

test('resolves the system preference to a concrete theme', () => {
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('light', true), 'light');
});

test('rejects unknown providers instead of guessing', () => {
  assert.throws(() => providerOption('gemini'), /Unknown provider: gemini/);
});

test('persists the opaque panel choice, translucent unless it is exactly true', () => {
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };

  assert.equal(loadPanelOpaque(storage), false);
  savePanelOpaque(storage, true);
  assert.equal(data.get('deski.panelOpaque'), 'true');
  assert.equal(loadPanelOpaque(storage), true);
  savePanelOpaque(storage, false);
  assert.equal(loadPanelOpaque(storage), false);
  data.set('deski.panelOpaque', 'yes');
  assert.equal(loadPanelOpaque(storage), false);
});
