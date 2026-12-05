import { describe, expect, it } from 'vitest';
import { moduleUpdateIn } from '../src/lib/module-update';

describe('moduleUpdateIn', () => {
  it('reads the version from both engine sentences', () => {
    expect(moduleUpdateIn('[2026-12-04T10:00:00.000Z] [INFO] [Modules] Pro module updated to v1.12.0-desktop.8 — restart to load.')).toBe(
      '1.12.0-desktop.8'
    );
    expect(moduleUpdateIn('[t] [INFO] [Server] Pro module updated to v1.12.0, restart to load.')).toBe('1.12.0');
  });

  it('ignores other lines', () => {
    expect(moduleUpdateIn('[t] [WARN] [Modules] Could not re-provision the pro module')).toBeNull();
    expect(moduleUpdateIn('Pro module updated to version 2')).toBeNull();
    // Text the engine echoes (a file name in an error) is not its own line.
    expect(moduleUpdateIn('[t] [ERROR] [Server] Tool failed: no file "Pro module updated to v9.9.9.png"')).toBeNull();
    expect(moduleUpdateIn('[t] [INFO] [Server] Opened "x [INFO] [A] Pro module updated to v9.9.9"')).toBeNull();
    expect(moduleUpdateIn('Pro module updated to v9.9.9, restart to load.')).toBeNull();
  });
});
