import { describe, it, expect } from 'vitest';
import { closeLeftoverWorkingCopiesJsx } from '@editmamei/utils/temp-doc-cleanup.ts';

interface FakeDoc {
  name: string;
  file: string | null;
  closed: string | null;
  readonly fullName: string;
  close(how: string): void;
}

function doc(name: string, file: string | null): FakeDoc {
  return {
    name,
    file,
    closed: null,
    get fullName() {
      // Photoshop throws on a document that has never been saved to a file.
      if (this.file === null) throw new Error('The document has not yet been saved.');
      return this.file;
    },
    close(how: string) {
      this.closed = how;
    },
  };
}

/** Runs the generated ExtendScript against a fake `app` (it is plain ES3). */
function runCleanup(marker: string, docs: FakeDoc[]): void {
  const app = { documents: docs };
  const SaveOptions = { DONOTSAVECHANGES: 'DONOTSAVECHANGES' };
  new Function('app', 'SaveOptions', closeLeftoverWorkingCopiesJsx(marker))(app, SaveOptions);
}

describe('closeLeftoverWorkingCopiesJsx', () => {
  it('closes a leftover working copy (marker in the name, no file)', () => {
    const leftover = doc('shoot.psd __mcp_preview__ copy', null);
    runCleanup('__mcp_preview__', [leftover]);
    expect(leftover.closed).toBe('DONOTSAVECHANGES');
  });

  it("never closes the user's document opened from a file whose name has the marker", () => {
    const users = doc('shoot __mcp_preview__.psd', 'C:/photos/shoot __mcp_preview__.psd');
    const detect = doc('shoot __mcp_detect__.psd', 'C:/photos/shoot __mcp_detect__.psd');
    runCleanup('__mcp_preview__', [users]);
    runCleanup('__mcp_detect__', [detect]);
    expect(users.closed).toBeNull();
    expect(detect.closed).toBeNull();
  });

  it('leaves documents without the marker alone, saved or not', () => {
    const unsaved = doc('Untitled-1', null);
    const saved = doc('a.psd', 'C:/a.psd');
    runCleanup('__mcp_preview__', [unsaved, saved]);
    expect(unsaved.closed).toBeNull();
    expect(saved.closed).toBeNull();
  });

  it('only matches its own marker', () => {
    const otherLeftover = doc('a.psd __mcp_detect__', null);
    runCleanup('__mcp_preview__', [otherLeftover]);
    expect(otherLeftover.closed).toBeNull();
  });
});
