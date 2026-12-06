import { describe, it, expect } from 'vitest';
import {
  exeLaunchSpec,
  flatpakLaunchSpec,
  pdeathsigLaunchSpec,
} from '@editmamei/backends/gimp/launcher.ts';

describe('gimp launcher specs', () => {
  it('exeLaunchSpec runs the exe directly with no extra args', () => {
    expect(exeLaunchSpec('C:\\GIMP\\bin\\gimp-console-3.exe')).toEqual({
      command: 'C:\\GIMP\\bin\\gimp-console-3.exe',
      args: [],
    });
  });

  it('pdeathsigLaunchSpec puts the launch under setpriv --pdeathsig KILL', () => {
    expect(
      pdeathsigLaunchSpec(
        { command: '/usr/bin/gimp-console-3.2', args: ['-x'] },
        '/usr/bin/setpriv'
      )
    ).toEqual({
      command: '/usr/bin/setpriv',
      args: ['--pdeathsig', 'KILL', '/usr/bin/gimp-console-3.2', '-x'],
    });
  });

  it('flatpakLaunchSpec runs gimp-console-3.2 through flatpak run', () => {
    expect(flatpakLaunchSpec()).toEqual({
      command: 'flatpak',
      args: ['run', '--die-with-parent', '--command=gimp-console-3.2', 'org.gimp.GIMP'],
    });
  });
});
