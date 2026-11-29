import { jsLit } from './jsx.js';

/**
 * ExtendScript that closes, without saving, every leftover working copy a killed script left
 * open: a document whose name contains `marker` and that has never been saved to a file.
 *
 * The working copies come from `orig.duplicate(orig.name + ' <marker>')` and are only ever
 * saved with `saveAs(..., asCopy = true)`, so they never gain a file. A document the user
 * opened from disk always has one, even when its file name happens to contain the marker, so
 * it is never closed here. `fullName` throws on a document with no file, which is the test.
 */
export function closeLeftoverWorkingCopiesJsx(marker: string): string {
  return `
    for (var __tdi = app.documents.length - 1; __tdi >= 0; __tdi--) {
      try {
        var __tdd = app.documents[__tdi];
        if (String(__tdd.name).indexOf(${jsLit(marker)}) === -1) continue;
        var __tdHasFile = true;
        try { __tdHasFile = !!__tdd.fullName; } catch (__tdNoFile) { __tdHasFile = false; }
        if (__tdHasFile) continue;
        try { __tdd.close(SaveOptions.DONOTSAVECHANGES); } catch (__tdcErr) {}
      } catch (__tdlErr) {}
    }`;
}
