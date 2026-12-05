// Saved chats: the calls into the app (everything stays in the app's data folder on this computer) and the on/off switch.
import { invoke } from '@tauri-apps/api/core';
import { parseKeepHistory, type SavedChat } from './history';
import type { ChatMsg } from './types';

export const chatsList = () => invoke<SavedChat[]>('chats_list');
export const chatLoad = (id: string) => invoke<unknown>('chat_load', { id });
export const chatSave = (id: string | null, title: string, messages: ChatMsg[]) =>
  invoke<string>('chat_save', { id, title, messages });
export const chatDelete = (id: string) => invoke<void>('chat_delete', { id });
export const chatsDeleteAll = () => invoke<void>('chats_delete_all');

const KEY = 'editmamei.chat.history.v1';

function load(): boolean {
  try {
    return parseKeepHistory(localStorage.getItem(KEY));
  } catch {
    return true;
  }
}

/** The "Save chats" switch (Settings, General): on unless the person turned it off. */
export const historyPrefs = $state({ keep: load() });

export function setKeepHistory(keep: boolean): void {
  historyPrefs.keep = keep;
  try {
    localStorage.setItem(KEY, JSON.stringify({ keep }));
  } catch {
    // storage is not available; the choice lasts until the app closes
  }
}
