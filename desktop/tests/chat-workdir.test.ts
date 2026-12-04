import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/path', () => ({
  tempDir: async () => 'C:\\Users\\someone\\AppData\\Local\\Temp\\',
  downloadDir: async () => 'C:\\Users\\someone\\Downloads\\'
}));

import { chatWorkDir, resetChatWorkDir, workDirLine } from '../src/lib/chat/workdir';

beforeEach(() => resetChatWorkDir());

describe('chat work folder', () => {
  it("is the user's temp folder without a trailing separator, asked once", async () => {
    let asked = 0;
    const resolve = async () => {
      asked++;
      return '/var/folders/ab/T/';
    };
    expect(await chatWorkDir(resolve)).toBe('/var/folders/ab/T');
    expect(await chatWorkDir(resolve)).toBe('/var/folders/ab/T');
    expect(asked).toBe(1);
  });

  it('uses the system temp folder by default, and null when the system cannot say', async () => {
    expect(await chatWorkDir()).toBe('C:\\Users\\someone\\AppData\\Local\\Temp');
    resetChatWorkDir();
    expect(await chatWorkDir(async () => Promise.reject(new Error('no')))).toBeNull();
  });

  it('tells the model to write only there and never to shared or public places', () => {
    const line = workDirLine('C:\\Users\\someone\\AppData\\Local\\Temp');
    expect(line).toContain('only in the folder C:\\Users\\someone\\AppData\\Local\\Temp');
    expect(line).toContain('"editmamei-"');
    expect(line).toMatch(/Never write to a shared or public folder, to \/tmp/);
  });
});
