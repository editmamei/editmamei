// The app's way to Anthropic: the Rust command holds the key, so it never reaches this code.
import { invoke } from '@tauri-apps/api/core';
import { errorCode, errorText } from '../errors';
import { CancelledError } from './types';
import type { AnthropicIO } from './anthropic';
import type { ModelListing } from './openai';

export function tauriAnthropicIO(): AnthropicIO {
  return {
    async chat(id, body, signal) {
      const onAbort = () => void invoke('ai_cancel', { id });
      signal.addEventListener('abort', onAbort);
      try {
        return await invoke('anthropic_chat', { id, body });
      } catch (e) {
        if (errorCode(e) === 'cancelled') throw new CancelledError();
        throw new Error(errorText(e));
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    }
  };
}

export const anthropicKeySet = (key: string) => invoke<void>('anthropic_key_set', { key });
export const anthropicKeyClear = () => invoke<void>('anthropic_key_clear');
export const anthropicKeyIsSet = () => invoke<boolean>('anthropic_key_is_set');
export const anthropicModels = () => invoke<ModelListing[]>('anthropic_models');
