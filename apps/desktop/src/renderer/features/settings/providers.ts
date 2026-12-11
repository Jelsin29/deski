import type { Provider } from '../../../shared/deski-api.js';

export interface ProviderOption {
  id: Provider;
  name: string;
  /** UI suggestions; saved custom models are not restricted to this list. */
  models: readonly string[];
}

export const PROVIDERS: readonly ProviderOption[] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    models: ['gpt-5', 'gpt-5-mini'],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
  },
];

export const DEFAULT_PROVIDER: Provider = 'openai';

export function providerOption(id: Provider): ProviderOption {
  const option = PROVIDERS.find((provider) => provider.id === id);
  if (!option) throw new Error(`Unknown provider: ${id}`);
  return option;
}

/** Keeps the current model when it belongs to the provider, else suggests the first. */
export function modelForProvider(id: Provider, currentModel: string): string {
  const { models } = providerOption(id);
  // Every provider lists at least one model.
  return models.includes(currentModel) ? currentModel : models[0]!;
}
