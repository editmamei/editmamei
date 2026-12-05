import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoked: string[] = [];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string) => {
    invoked.push(cmd);
    return 'C:\\Users\\someone\\AppData\\Local\\com.editmamei.desktop\\work\\';
  }
}));

vi.mock('@tauri-apps/api/path', () => ({
  downloadDir: async () => 'C:\\Users\\someone\\Downloads\\',
  homeDir: async () => 'C:\\Users\\someone\\'
}));

import { chatWorkDir, resetChatWorkDir, userHome, workDirLine, workFolderLine } from '../src/lib/chat/workdir';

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

  it("uses the app's private work folder by default, never the system temp folder, and null when it can't be made", async () => {
    expect(await chatWorkDir()).toBe('C:\\Users\\someone\\AppData\\Local\\com.editmamei.desktop\\work');
    expect(invoked).toEqual(['chat_work_dir']);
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

describe('home folder and working folder line', () => {
  it('the home folder comes without a trailing separator, and null when the system cannot say', async () => {
    expect(await userHome()).toBe('C:\\Users\\someone');
    resetChatWorkDir();
    expect(await userHome(async () => Promise.reject(new Error('no')))).toBeNull();
  });

  it('names the working folder, or says there is none, and never to read upward', () => {
    expect(workFolderLine('C:\\Users\\someone\\Work')).toContain('the working folder C:\\Users\\someone\\Work and the folders inside it');
    expect(workFolderLine('  ')).toContain('no working folder');
    expect(workFolderLine('')).toMatch(/never the folders above it/);
  });
});
