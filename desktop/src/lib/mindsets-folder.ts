// Mindsets are `.mindset` files the engine keeps in one folder. Rust opens it in the file manager (a fixed path, made if missing);
// the window gets the path back to show.
import { invoke } from '@tauri-apps/api/core';

export const openMindsetsFolder = () => invoke<string>('mindsets_open_folder');
