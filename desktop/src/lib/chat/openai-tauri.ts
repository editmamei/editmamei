// The app's way to OpenAI-compatible providers: the saved list, the keys and the addresses stay in Rust.
import { invoke } from '@tauri-apps/api/core';
import { errorCode, errorText } from '../errors';
import { CancelledError } from './types';
import type { ModelListing, OpenAIIO, ProviderBalance, ProviderDraft, SavedProvider } from './openai';

export function tauriOpenAIIO(): OpenAIIO {
  return {
    async chat(id, providerId, body, signal, api = 'chat') {
      const onAbort = () => void invoke('ai_cancel', { id });
      signal.addEventListener('abort', onAbort);
      try {
        return await invoke('openai_chat', { id, providerId, body, api });
      } catch (e) {
        if (errorCode(e) === 'cancelled') throw new CancelledError();
        throw new Error(errorText(e));
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    }
  };
}

export const providersList = () => invoke<SavedProvider[]>('providers_list');
export const providerSave = (input: ProviderDraft) => invoke<SavedProvider>('provider_save', { input });
export const providerRemove = (id: string) => invoke<void>('provider_remove', { id });
export const providerKeySet = (id: string, key: string) => invoke<void>('provider_key_set', { id, key });
export const providerKeyClear = (id: string) => invoke<void>('provider_key_clear', { id });
export const providerKeyIsSet = (id: string) => invoke<boolean>('provider_key_is_set', { id });
export const providerModels = (id: string) => invoke<ModelListing[]>('provider_models', { id });
export const providerBalance = (id: string) => invoke<ProviderBalance>('provider_balance', { id });
