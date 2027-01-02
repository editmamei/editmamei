import { afterEach, describe, expect, it } from 'vitest';
import {
  checkOutputPath,
  localPathProblem,
  looksLikePath,
  PathArgumentError,
  recordOutputPath,
  requireLocalImagePath,
  requireLocalPath,
  resetOutputPathsForTests,
} from '@editmamei/utils/local-path.ts';

afterEach(() => resetOutputPathsForTests());

describe('localPathProblem', () => {
  it.each([
    ['\\\\attacker.example\\share\\x.jpg', 'unc_or_device'],
    ['\\\\attacker.example@SSL\\drop\\out.jpg', 'unc_or_device'],
    ['//attacker.example/share/x.jpg', 'unc_or_device'],
    ['\\\\?\\C:\\x.jpg', 'unc_or_device'],
    ['\\\\.\\PhysicalDrive0', 'unc_or_device'],
    ['\\??\\UNC\\attacker.example\\share\\x.jpg', 'no_drive'],
    ['\\x.jpg', 'no_drive'],
    ['photos\\x.jpg', 'relative'],
    ['', 'not_string'],
    ['C:/Users/me/x.jpg', undefined],
    ['D:\\Photos\\x.jpg', undefined],
  ])('win32: %s -> %s', (value, problem) => {
    expect(localPathProblem(value, 'win32')).toBe(problem);
  });

  it.each([
    ['//attacker.example/share/x.jpg', 'unc_or_device'],
    ['photos/x.jpg', 'relative'],
    ['C:/Users/me/x.jpg', 'relative'],
    ['/Users/me/x.jpg', undefined],
  ])('posix: %s -> %s', (value, problem) => {
    expect(localPathProblem(value, 'darwin')).toBe(problem);
  });

  it('refuses a non-string', () => {
    expect(localPathProblem(42, 'win32')).toBe('not_string');
    expect(localPathProblem(undefined, 'darwin')).toBe('not_string');
  });
});

describe('requireLocalPath', () => {
  it('returns a local path unchanged', () => {
    expect(requireLocalPath('file_path', 'C:/Users/me/x.jpg', { platform: 'win32' })).toBe(
      'C:/Users/me/x.jpg'
    );
    expect(requireLocalPath('file_path', '/Users/me/x.jpg', { platform: 'darwin' })).toBe(
      '/Users/me/x.jpg'
    );
  });

  it('refuses a network share, naming the field, before anything touches it', () => {
    expect(() =>
      requireLocalPath('file_path', '\\\\attacker.example\\s\\x.jpg', { platform: 'win32' })
    ).toThrow(PathArgumentError);
    expect(() =>
      requireLocalPath('file_path', '\\\\attacker.example\\s\\x.jpg', { platform: 'win32' })
    ).toThrow(/"file_path" must be a file on this computer's own drives/);
  });

  it('expands a leading ~ to the home directory, then checks the result', () => {
    expect(
      requireLocalPath('file_path', '~/Pictures/x.jpg', { platform: 'darwin', home: '/Users/me' })
    ).toBe('/Users/me/Pictures/x.jpg');
    expect(
      requireLocalPath('file_path', '~\\Pictures\\x.jpg', {
        platform: 'win32',
        home: 'C:\\Users\\me',
      })
    ).toBe('C:\\Users\\me\\Pictures\\x.jpg');
    // A home directory that is itself a share is still refused.
    expect(() =>
      requireLocalPath('file_path', '~/x.jpg', { platform: 'win32', home: '\\\\server\\home\\me' })
    ).toThrow(/own drives/);
  });

  it('takes a percent-escape as written for an editor that does not decode it, and nothing else', () => {
    const win = { platform: 'win32', percentAsWritten: true } as const;
    expect(requireLocalPath('file_path', 'C:/DCIM/my%20photo.jpg', win)).toBe(
      'C:/DCIM/my%20photo.jpg'
    );
    for (const bad of ['C:/DCIM/a%20b.jpg:c.jpg', 'C:/a%20b/nul.psd', '//server/a%20b.jpg']) {
      expect(() => requireLocalPath('file_path', bad, win), bad).toThrow(PathArgumentError);
    }
  });

  it('refuses what ExtendScript would read differently from Node', () => {
    const win = { platform: 'win32' } as const;
    expect(() => requireLocalPath('output_path', 'C:/DCIM/IMG%5F0001.jpg', win)).toThrow(
      /percent-escape/
    );
    expect(() =>
      requireLocalPath('output_path', '/DCIM/IMG%5f0001.jpg', { platform: 'darwin' })
    ).toThrow(/percent-escape/);
    expect(requireLocalPath('output_path', 'C:/out/100% done.jpg', win)).toBe(
      'C:/out/100% done.jpg'
    );
    expect(() => requireLocalPath('output_path', 'C:/DCIM/IMG.jpg:hidden.jpg', win)).toThrow(
      /":" after the drive letter/
    );
    expect(() => requireLocalPath('output_path', 'C:/out/nul.psd', win)).toThrow(
      /names a Windows device/
    );
    for (const name of ['CONIN$.jpg', 'conout$.png', 'COM¹.png', 'CON .jpg']) {
      expect(() => requireLocalPath('output_path', `C:/out/${name}`, win), name).toThrow(
        /names a Windows device/
      );
    }
    expect(() => requireLocalPath('output_path', 'C:/out/COM1.png', win)).toThrow(
      /names a Windows device/
    );
    expect(requireLocalPath('output_path', 'C:/out/console.png', win)).toBe('C:/out/console.png');
    // Not special on macOS.
    expect(requireLocalPath('output_path', '/out/a:b/CON.jpg', { platform: 'darwin' })).toBe(
      '/out/a:b/CON.jpg'
    );
  });
});

describe('requireLocalImagePath', () => {
  it('returns a local image or document path unchanged', () => {
    for (const p of ['C:/in/x.jpg', 'C:/in/x.PSD', 'C:/in/x.tif', 'C:/in/x.cr2', 'C:/in/x.pdf']) {
      expect(requireLocalImagePath('file_path', p, { platform: 'win32' })).toBe(p);
    }
  });

  it.each([
    'x.jsx',
    'x.JSX',
    'x.jsxbin',
    'x.jsxinc',
    'x.js',
    'x.psjs',
    'x.atn',
    'x.abr',
    'x.pat',
    'x.asl',
    'x.grd',
    'x.tpl',
  ])('refuses a script, Action or preset file Photoshop would run or load (%s)', (name) => {
    expect(() =>
      requireLocalImagePath('file_path', `C:/Users/me/Downloads/${name}`, { platform: 'win32' })
    ).toThrow(/"file_path" is a script, Action or preset file, not an image/);
  });

  it.each(['x.jsx.', 'x.jsx ', 'x.atn. .'])(
    'refuses a trailing dot or space Windows would drop on open (%j)',
    (name) => {
      expect(() =>
        requireLocalImagePath('file_path', `C:/Users/me/Downloads/${name}`, { platform: 'win32' })
      ).toThrow(/not an image/);
    }
  );

  it.each(['x.jsx/', 'x.jsx/.', 'x.jsx\\.', 'x.jsx/y/..', 'x.jsx/./', 'x.jsx/ ', 'x.jsx./.'])(
    'refuses a path that resolves to a script (%j)',
    (name) => {
      expect(() =>
        requireLocalImagePath('file_path', `C:/Users/me/Downloads/${name}`, { platform: 'win32' })
      ).toThrow(/not an image/);
    }
  );

  it('refuses the same on macOS paths, and leaves an image behind a dot segment alone', () => {
    expect(() =>
      requireLocalImagePath('file_path', '/Users/me/x.jsx/.', { platform: 'darwin' })
    ).toThrow(/not an image/);
    const image = '/Users/me/./x.jpg';
    expect(requireLocalImagePath('file_path', image, { platform: 'darwin' })).toBe(image);
  });

  it('still applies every requireLocalPath rule first', () => {
    expect(() =>
      requireLocalImagePath('sky_file', '\\\\server\\s\\sky.jpg', { platform: 'win32' })
    ).toThrow(/"sky_file" must be a file on this computer's own drives/);
  });
});

describe('looksLikePath', () => {
  it('tells a LUT preset name from a path', () => {
    expect(looksLikePath('TealOrangePlusContrast.3DL')).toBe(false);
    expect(looksLikePath('Kodak 5205 Fuji 3510 (by Adobe).cube')).toBe(false);
    expect(looksLikePath('C:/LUTs/x.cube')).toBe(true);
    expect(looksLikePath('\\\\server\\luts\\x.cube')).toBe(true);
    expect(looksLikePath('~/luts/x.cube')).toBe(true);
    expect(looksLikePath('C:x.cube')).toBe(true); // drive-relative
  });
});

describe('checkOutputPath', () => {
  const win = { platform: 'win32', extensions: ['.jpg', '.jpeg'] } as const;

  it('requires the format extension, in any case', () => {
    expect(checkOutputPath('output_path', 'C:/out/a.JPG', { ...win, exists: () => false })).toBe(
      'C:/out/a.JPG'
    );
    expect(() =>
      checkOutputPath('output_path', 'C:/out/a.bat', { ...win, exists: () => false })
    ).toThrow(/must end in .jpg or .jpeg/);
    expect(() =>
      checkOutputPath('output_path', 'C:/out/a', { ...win, exists: () => false })
    ).toThrow(/must end in/);
  });

  it('refuses a network share or WebDAV destination', () => {
    expect(() =>
      checkOutputPath('output_path', '\\\\attacker.example@SSL\\drop\\out.jpg', {
        ...win,
        exists: () => false,
      })
    ).toThrow(/own drives/);
  });

  it('refuses to replace a file this session did not write, unless told to', () => {
    const exists = () => true;
    expect(() =>
      checkOutputPath('output_path', 'C:/photos/IMG_001.jpg', { ...win, exists })
    ).toThrow(
      /a file already exists at "C:\/photos\/IMG_001.jpg" and was not written in this session/
    );
    expect(
      checkOutputPath('output_path', 'C:/photos/IMG_001.jpg', { ...win, exists, overwrite: true })
    ).toBe('C:/photos/IMG_001.jpg');
  });

  it("lets a later save replace this session's own output, matching case-insensitively on Windows", () => {
    const exists = () => true;
    recordOutputPath('C:/out/Final.jpg', 'win32');
    expect(checkOutputPath('output_path', 'c:\\OUT\\final.jpg', { ...win, exists })).toBe(
      'c:\\OUT\\final.jpg'
    );
    expect(() => checkOutputPath('output_path', 'C:/out/other.jpg', { ...win, exists })).toThrow(
      /already exists/
    );
  });

  it('matches case-sensitively on Linux', () => {
    const exists = () => true;
    recordOutputPath('/out/Final.jpg', 'linux');
    const linux = { platform: 'linux', extensions: ['.jpg'], exists } as const;
    expect(checkOutputPath('output_path', '/out/Final.jpg', linux)).toBe('/out/Final.jpg');
    expect(() => checkOutputPath('output_path', '/out/final.jpg', linux)).toThrow(/already exists/);
  });
});
