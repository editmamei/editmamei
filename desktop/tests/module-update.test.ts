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
  });
});
