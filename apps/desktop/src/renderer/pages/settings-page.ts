import type { DeskiApi, Provider, ShortcutInfo, ShortcutRefusal } from '../../shared/deski-api.js';
import { LIMITS } from '../../shared/limits.ts';
import { errorMessage } from '../api/error-message.ts';
import { iconButton } from '../components/atoms/icon-button.ts';
import { keyCaps } from '../components/molecules/key-caps.ts';
import { notice } from '../components/molecules/notice.ts';
import { h } from '../dom.ts';
import {
  DEFAULT_PROVIDER,
  PROVIDERS,
  providerOption,
  type ProviderOption,
} from '../features/settings/providers.ts';
import {
  LANGUAGE_NAMES,
  LANGUAGE_PREFERENCES,
  type LanguagePreference,
} from '../features/settings/language.ts';
import { shortcutKeys } from '../features/panel/shortcut-keys.ts';
import { recordKey } from '../features/settings/shortcut-recorder.ts';
import { THEME_PREFERENCES, type ThemePreference } from '../features/settings/theme.ts';
import { t } from '../i18n/index.ts';

type SettingsApi = Pick<
  DeskiApi,
  | 'platform'
  | 'backendMode'
  | 'checkHealth'
  | 'getSettings'
  | 'updateSettings'
  | 'saveToken'
  | 'getTokenStatus'
  | 'getShortcut'
  | 'setShortcut'
>;

export interface SettingsPageOptions {
  theme: ThemePreference;
  language: LanguagePreference;
  /** Whether the compact panel is solid instead of translucent. */
  panelOpaque: boolean;
  onBack(): void;
  onThemeChange(theme: ThemePreference): void;
  onLanguageChange(language: LanguagePreference): void;
  onPanelOpaqueChange(opaque: boolean): void;
}

export interface SettingsPageView {
  element: HTMLElement;
  /** Reloads backend state each time the page is shown. */
  open(): Promise<void>;
  /** Shows the theme another window chose, so the picker never disagrees with the window. */
  showTheme(theme: ThemePreference): void;
  /** Shows the panel opacity another window chose. */
  showPanelOpaque(opaque: boolean): void;
}

function section(title: string, description: HTMLElement, body: HTMLElement): HTMLElement {
  return h('section', { className: 'settings-section' }, [
    h('h2', { className: 'settings-section__title', text: title }),
    description,
    body,
  ]);
}

function description(text: string): HTMLParagraphElement {
  return h('p', { className: 'settings-section__description', text });
}

function primaryButton(label: string): HTMLButtonElement {
  return h('button', { className: 'button button--primary', text: label, attrs: { type: 'submit' } });
}

/** Disables the button while the action runs so it cannot be sent twice. */
async function whileBusy(button: HTMLButtonElement, action: () => Promise<void>): Promise<void> {
  button.disabled = true;
  try {
    await action();
  } finally {
    button.disabled = false;
  }
}

/** The message for a refused shortcut, worded for the platform's own modifier names. */
function refusalMessage(reason: ShortcutRefusal, platform: string): string {
  const { errors, unsupported } = t.settings.shortcut;
  const messages: Record<ShortcutRefusal, string> = {
    invalid: errors.invalid,
    'needs-modifier': platform === 'darwin' ? errors.needsModifierMac : errors.needsModifierOther,
    reserved: errors.reserved,
    taken: errors.taken,
    unsupported,
    unsaved: errors.unsaved,
  };
  return messages[reason];
}

export function createSettingsPage(api: SettingsApi, options: SettingsPageOptions): SettingsPageView {
  let provider: Provider = DEFAULT_PROVIDER;
  // A provider absent here has an unknown key status: the status was not loaded.
  let tokenStates: Partial<Record<Provider, boolean>> = {};
  // Set while the token status could not be loaded; shown for unknown providers.
  let tokenError: string | null = null;
  // The provider save button is enabled only when it is not saving and the page is ready.
  let loading = false;
  let savingProvider = false;
  // Each open() starts a load; only the latest one may apply its result.
  let loadGeneration = 0;

  const backendBadge = h('span', { className: 'status-badge' });
  const providerStatus = h('div', { className: 'form-status' });
  const tokenStatus = h('div', { className: 'form-status' });
  const tokenConfigured = h('p', { className: 'field__hint' });

  // Provider and model
  const providerInputs = PROVIDERS.map((option) =>
    h('input', {
      attrs: { type: 'radio', name: 'provider', value: option.id },
      on: { change: () => selectProvider(option.id) },
    }),
  );
  const modelInput = h('select', {
    className: 'text-input',
    attrs: {
      id: 'model-input',
      required: true,
    },
  });
  const providerSave = primaryButton(t.settings.provider.save);

  const providerCard = (option: ProviderOption, input: HTMLInputElement): HTMLElement =>
    h('label', { className: 'choice-card' }, [
      input,
      h('span', { className: 'choice-card__title', text: option.name }),
      h('span', { className: 'choice-card__description', text: t.settings.provider[option.id] }),
    ]);

  const providerFieldset = h('fieldset', { className: 'choice-grid' }, [
    h('legend', { className: 'visually-hidden', text: t.settings.provider.title }),
    ...PROVIDERS.map((option, index) => providerCard(option, providerInputs[index]!)),
  ]);
  const providerForm = h('form', { className: 'settings-section__body', on: { submit: saveProvider } }, [
    providerFieldset,
    h('div', { className: 'field' }, [
      h('label', { className: 'field__label', text: t.settings.provider.model, attrs: { for: 'model-input' } }),
      modelInput,
      h('span', { className: 'field__hint', text: t.settings.provider.modelHint }),
    ]),
    h('div', { className: 'form-actions' }, [providerSave, providerStatus]),
  ]);

  // API key
  const tokenDescription = description('');
  const tokenInput = h('input', {
    className: 'text-input',
    attrs: { id: 'token-input', type: 'password', required: true, maxlength: String(LIMITS.apiKey), autocomplete: 'off', spellcheck: 'false' },
  });
  const tokenSave = primaryButton(t.settings.token.save);
  const tokenForm = h('form', { className: 'settings-section__body', on: { submit: saveToken } }, [
    h('div', { className: 'field' }, [
      h('label', { className: 'field__label', text: t.settings.token.label, attrs: { for: 'token-input' } }),
      tokenInput,
      tokenConfigured,
    ]),
    h('div', { className: 'form-actions' }, [tokenSave, tokenStatus]),
  ]);

  // Appearance
  const picker = <Value extends string>(
    name: string,
    label: string,
    values: readonly Value[],
    selected: Value,
    labelOf: (value: Value) => string,
    onChange: (value: Value) => void,
  ): HTMLElement =>
    h('div', { className: 'field' }, [
      h('span', { className: 'field__label', text: label }),
      h(
        'div',
        { className: 'segmented', attrs: { role: 'radiogroup', 'aria-label': label } },
        values.map((value) =>
          h('label', { className: 'segmented__option' }, [
            h('input', {
              attrs: { type: 'radio', name, value, checked: value === selected },
              on: { change: () => onChange(value) },
            }),
            h('span', { text: labelOf(value) }),
          ]),
        ),
      ),
    ]);
  const panelOpaqueInput = h('input', {
    attrs: { type: 'checkbox', name: 'panel-opaque', checked: options.panelOpaque },
    on: { change: () => options.onPanelOpaqueChange(panelOpaqueInput.checked) },
  });
  const appearanceBody = h('div', { className: 'settings-section__body' }, [
    picker('theme', t.settings.appearance.theme, THEME_PREFERENCES, options.theme, (theme) => t.settings.appearance[theme], options.onThemeChange),
    picker(
      'language',
      t.settings.appearance.language,
      LANGUAGE_PREFERENCES,
      options.language,
      (language) => (language === 'system' ? t.settings.appearance.system : LANGUAGE_NAMES[language]),
      options.onLanguageChange,
    ),
    h('div', { className: 'field' }, [
      h('label', { className: 'toggle-option' }, [
        panelOpaqueInput,
        h('span', { className: 'toggle-option__label', text: t.settings.appearance.panelOpaque }),
      ]),
      h('span', { className: 'field__hint', text: t.settings.appearance.panelOpaqueHint }),
    ]),
  ]);

  // Keyboard shortcut
  let shortcut: ShortcutInfo | null = null;
  let stopRecording: (() => void) | null = null;
  const shortcutKeysView = h('div', { className: 'shortcut-setting__keys' });
  const shortcutStatus = h('div', { className: 'form-status' });
  const shortcutChange = h('button', { className: 'button', text: t.settings.shortcut.change, attrs: { type: 'button' }, on: { click: () => startRecording() } });
  const shortcutReset = h('button', { className: 'button', text: t.settings.shortcut.reset, attrs: { type: 'button' }, on: { click: () => void applyShortcut(shortcut!.default) } });
  const shortcutActions = h('div', { className: 'form-actions' }, [shortcutChange, shortcutReset, shortcutStatus]);
  const shortcutBody = h('div', { className: 'settings-section__body' }, [shortcutKeysView, shortcutActions]);

  const element = h('section', { className: 'page settings-page' }, [
    h('header', { className: 'page-header titlebar-drag' }, [
      iconButton({ icon: 'arrowLeft', label: t.settings.back, onClick: options.onBack }),
      h('h1', { className: 'page-header__title', text: t.settings.title }),
      backendBadge,
    ]),
    h('div', { className: 'settings-page__content' }, [
      section(t.settings.provider.title, description(t.settings.provider.description), providerForm),
      section(t.settings.token.title, tokenDescription, tokenForm),
      section(t.settings.appearance.title, description(t.settings.appearance.description), appearanceBody),
      section(t.settings.shortcut.title, description(t.settings.shortcut.description), shortcutBody),
    ]),
  ]);

  /** A known status wins; without one the load error explains why it is unknown. */
  function renderTokenStatus(): void {
    const configured = tokenStates[provider];
    tokenConfigured.textContent =
      configured === undefined && tokenError !== null
        ? tokenError
        : configured
          ? t.settings.token.configured
          : t.settings.token.missing;
  }

  /** While the saved settings load, the provider choice cannot be edited or saved. */
  function setLoading(value: boolean): void {
    loading = value;
    providerFieldset.disabled = loading;
    modelInput.disabled = loading;
    syncProviderSave();
  }

  function syncProviderSave(): void {
    providerSave.disabled = loading || savingProvider;
  }

  function renderModels(models: readonly string[], selected: string): void {
    modelInput.replaceChildren(...models.map((name) => h('option', { text: name, attrs: { value: name } })));
    modelInput.value = selected;
  }

  function selectProvider(id: Provider): void {
    provider = id;
    providerInputs.forEach((input) => { input.checked = input.value === id; });
    const { models, name } = providerOption(id);
    renderModels(models, models[0]!);
    tokenDescription.textContent = t.settings.token.description(name);
    renderTokenStatus();
  }

  /** Selects a saved model, listing it first when it is not one of the suggestions. */
  function selectSavedSettings(id: Provider, model: string): void {
    selectProvider(id);
    const { models } = providerOption(id);
    renderModels(models.includes(model) ? models : [model, ...models], model);
  }

  function setBackendBadge(state: 'checking' | 'connected' | 'disconnected' | 'fake'): void {
    backendBadge.className = `status-badge status-badge--${state}`;
    backendBadge.textContent = `${t.settings.backend.label}: ${t.settings.backend[state]}`;
  }

  function saveProvider(event: SubmitEvent): void {
    event.preventDefault();
    void (async () => {
      savingProvider = true;
      syncProviderSave();
      try {
        const result = await api.updateSettings({ provider, model: modelInput.value.trim() });
        providerStatus.replaceChildren(
          result.ok ? notice('success', t.settings.provider.saved) : notice('error', errorMessage(result.error)),
        );
      } finally {
        savingProvider = false;
        syncProviderSave();
      }
    })();
  }

  function saveToken(event: SubmitEvent): void {
    event.preventDefault();
    const selectedProvider = provider;
    void whileBusy(tokenSave, async () => {
      const result = await api.saveToken({ provider: selectedProvider, apiKey: tokenInput.value });
      if (result.ok) {
        tokenInput.value = '';
        tokenStates[selectedProvider] = result.data.configured;
        renderTokenStatus();
      }
      const providerName = providerOption(selectedProvider).name;
      tokenStatus.replaceChildren(
        result.ok ? notice('success', t.settings.token.saved(providerName)) : notice('error', errorMessage(result.error)),
      );
    });
  }

  /** Shows the shortcut, or why it cannot be changed here. */
  function renderShortcut(): void {
    const supported = shortcut?.supported ?? false;
    shortcutActions.hidden = !supported;
    if (shortcut === null) {
      shortcutKeysView.replaceChildren();
    } else if (!supported) {
      shortcutKeysView.replaceChildren(h('p', { className: 'field__hint', text: t.settings.shortcut.unsupported }));
    } else if (shortcut.shortcut === null) {
      shortcutKeysView.replaceChildren(h('span', { className: 'field__hint', text: t.settings.shortcut.none }));
    } else {
      shortcutKeysView.replaceChildren(...keyCaps(shortcutKeys(shortcut.shortcut, api.platform)));
    }
  }

  async function loadShortcut(): Promise<void> {
    stopRecording?.();
    shortcutStatus.replaceChildren();
    const result = await api.getShortcut().catch(() => null);
    shortcut = result?.ok ? result.data : null;
    renderShortcut();
    if (shortcut === null) shortcutStatus.replaceChildren(notice('error', t.errors.failed));
  }

  /** Listens for the next key combination, taking every key so none reaches the page (Esc included). */
  function startRecording(): void {
    const win = element.ownerDocument.defaultView!;
    shortcutChange.disabled = true;
    shortcutReset.disabled = true;
    shortcutStatus.replaceChildren(notice('warning', t.settings.shortcut.recording));
    const stop = (): void => {
      win.removeEventListener('keydown', onKey, true);
      win.removeEventListener('mousedown', onInterrupt, true);
      win.removeEventListener('blur', onInterrupt);
      shortcutChange.disabled = false;
      shortcutReset.disabled = false;
      stopRecording = null;
    };
    // Capture phase on the window, ahead of every other handler, and marked as handled.
    const onKey = (pressed: KeyboardEvent): void => {
      pressed.preventDefault();
      pressed.stopPropagation();
      const recorded = recordKey(pressed);
      if (recorded.kind === 'pending') return;
      stop();
      if (recorded.kind === 'cancel') shortcutStatus.replaceChildren();
      else void applyShortcut(recorded.accelerator);
    };
    // Clicking anywhere else, or leaving the window, gives up recording.
    const onInterrupt = (): void => {
      stop();
      shortcutStatus.replaceChildren();
    };
    win.addEventListener('keydown', onKey, true);
    win.addEventListener('mousedown', onInterrupt, true);
    win.addEventListener('blur', onInterrupt);
    stopRecording = stop;
  }

  async function applyShortcut(accelerator: string): Promise<void> {
    const result = await api.setShortcut(accelerator).catch(() => null);
    if (result === null) {
      shortcutStatus.replaceChildren(notice('error', t.errors.failed));
    } else if (!result.ok) {
      shortcutStatus.replaceChildren(notice('error', errorMessage(result.error)));
    } else if (result.data.saved) {
      shortcut = { ...shortcut!, shortcut: result.data.shortcut };
      renderShortcut();
      shortcutStatus.replaceChildren(notice('success', t.settings.shortcut.saved));
    } else {
      shortcutStatus.replaceChildren(notice('error', refusalMessage(result.data.reason, api.platform)));
    }
  }

  async function open(): Promise<void> {
    void loadShortcut();
    const generation = ++loadGeneration;
    providerStatus.replaceChildren();
    tokenStatus.replaceChildren();
    tokenStates = {};
    setBackendBadge('checking');
    setLoading(true);

    let loaded;
    try {
      loaded = await Promise.all([api.checkHealth(), api.getSettings(), api.getTokenStatus()]);
    } finally {
      if (generation === loadGeneration) setLoading(false);
    }
    if (generation !== loadGeneration) return;
    const [health, settings, tokens] = loaded;
    if (tokens.ok) {
      tokenStates = Object.fromEntries(tokens.data.map((item) => [item.provider, item.configured]));
      tokenError = null;
    } else {
      tokenError = errorMessage(tokens.error);
    }
    if (api.backendMode === 'fake') setBackendBadge('fake');
    else setBackendBadge(health.ok ? 'connected' : 'disconnected');
    if (settings.ok) {
      selectSavedSettings(settings.data.provider, settings.data.model);
    } else {
      providerStatus.replaceChildren(notice('warning', errorMessage(settings.error)));
    }
    renderTokenStatus();
  }

  selectProvider(provider);
  renderShortcut();
  const themeInputs = Array.from(appearanceBody.querySelectorAll<HTMLInputElement>('input[name="theme"]'));
  const showTheme = (theme: ThemePreference): void => {
    for (const input of themeInputs) input.checked = input.value === theme;
  };
  const showPanelOpaque = (opaque: boolean): void => {
    panelOpaqueInput.checked = opaque;
  };
  return { element, open, showTheme, showPanelOpaque };
}
