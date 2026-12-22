/**
 * Tests for the JSX-interpolation escape helpers.
 *
 * Every ExtendScript snippet built by Editmamei depends on `jsLit` /
 * `jsNum` / `jsBool` to safely interpolate values from tool args. These
 * helpers are the injection-prevention boundary — adversarial inputs
 * (embedded quotes, line/paragraph separators, NaN coercion, BigInt,
 * Symbol, etc.) MUST land as valid ExtendScript literals or fail
 * deterministically. The indirect coverage via tests/unit/extendscript
 * doesn't enumerate these cases.
 */
import { runInNewContext } from 'node:vm';
import { describe, it, expect } from 'vitest';
import { asciiScript, escapeFormatCharacters, jsLit, jsNum, jsBool } from '@editmamei/utils/jsx.js';

describe('jsLit', () => {
  it('wraps a plain string in quotes', () => {
    expect(jsLit('hello')).toBe('"hello"');
  });

  it('escapes embedded double quotes', () => {
    expect(jsLit('foo"bar')).toBe('"foo\\"bar"');
  });

  it('escapes backslashes', () => {
    expect(jsLit('C:\\path')).toBe('"C:\\\\path"');
  });

  it('escapes newlines and tabs', () => {
    expect(jsLit('a\nb\tc')).toBe('"a\\nb\\tc"');
  });

  it('escapes carriage returns', () => {
    expect(jsLit('a\rb')).toBe('"a\\rb"');
  });

  it('preserves the empty string as ""', () => {
    expect(jsLit('')).toBe('""');
  });

  it('coerces non-strings via String()', () => {
    expect(jsLit(42)).toBe('"42"');
    expect(jsLit(null)).toBe('"null"');
    expect(jsLit(undefined)).toBe('"undefined"');
    expect(jsLit(true)).toBe('"true"');
  });

  it('round-trips line/paragraph separators through JSON.parse', () => {
    // U+2028 / U+2029 are valid string-literal characters in ECMAScript
    // 2019+ \u2014 both Node JS and ExtendScript accept them inside string
    // literals. JSON.stringify is allowed to emit them either as raw
    // chars or as \\u escapes; the contract we care about is that the
    // literal round-trips and that interpolation can't break out of the
    // string.
    const LS = '\u2028';
    const PS = '\u2029';
    const input = `a${LS}b${PS}c`;
    const out = jsLit(input);
    expect(JSON.parse(out)).toBe(input);
  });

  it('escapes non-ASCII so the emitted literal is pure ASCII', () => {
    // ExtendScript decodes a script file with no BOM and no #encoding
    // directive by the platform codepage. A raw 'ü' in one arrives mojibake
    // and a name comparison against it misses — which is what made
    // deleting a German Photoshop's own 'Farbfüllung 1' fail. Pure-ASCII
    // output is codepage-immune, and the parser restores the character.
    const out = jsLit('Farbfüllung 1');
    expect(out).toBe('"Farbf\\u00fcllung 1"');
    expect(out).toMatch(/^[ -~]*$/);
    expect(JSON.parse(out)).toBe('Farbfüllung 1');
  });

  it('escapes astral characters as a surrogate pair', () => {
    const out = jsLit('🎨');
    expect(out).toBe('"\\ud83c\\udfa8"');
    expect(out).toMatch(/^[ -~]*$/);
    expect(JSON.parse(out)).toBe('🎨');
  });

  it('leaves printable ASCII untouched', () => {
    expect(jsLit('Layer 1')).toBe('"Layer 1"');
  });

  // These cases are duplicated verbatim in go-core/jsx_test.go
  // (TestJsLitEscapeBoundaries). The two jsLit implementations emit literals
  // into the same scripts on different code paths, so they must agree
  // character for character — a divergence stays invisible until a non-ASCII
  // name reaches one emitter and not the other. Change one table, change both.
  it.each([
    ['DEL', '\u007f', '"\\u007f"'],
    ['line separator', '\u2028', '"\\u2028"'],
    ['paragraph separator', '\u2029', '"\\u2029"'],
    ['highest code point', '\u{10FFFF}', '"\\udbff\\udfff"'],
    ['tilde stays raw', '~', '"~"'],
    ['space stays raw', ' ', '" "'],
    ['already-escaped quote and backslash', 'a"b\\c', '"a\\"b\\\\c"'],
  ])('escape boundary: %s', (_name, input, want) => {
    expect(jsLit(input)).toBe(want);
  });

  it('never emits a character outside printable ASCII, whatever the input', () => {
    for (const input of ['Farbfüllung 1', 'é中😀', 'naïve — dash', '\u2028', '\u{10FFFF}', '']) {
      expect(jsLit(input)).toMatch(/^[ -~]*$/);
    }
  });

  it('handles NUL bytes via the standard JSON escape', () => {
    const out = jsLit('a\x00b');
    expect(JSON.parse(out)).toBe('a\x00b');
  });

  it('handles long strings without truncation', () => {
    const longStr = 'x'.repeat(10_000);
    const out = jsLit(longStr);
    expect(JSON.parse(out)).toBe(longStr);
  });
});

describe('asciiScript', () => {
  it.each([
    ['accented text', `'Crème brûlée à Genève'`, 'Crème brûlée à Genève'],
    ['text outside the Latin alphabet', `'한글 Ελληνικά'`, '한글 Ελληνικά'],
    ['an astral character', `'🎨'`, '🎨'],
    ['the first character above ASCII', `'\u0080'`, '\u0080'],
    ['the last UTF-16 unit', `'\uffff'`, '\uffff'],
    ['raw line and paragraph separators', `'a\u2028b\u2029c'`, 'a\u2028b\u2029c'],
    ['an escape already written', `'\\u00e9'`, 'é'],
    ['an escaped backslash before an accent', `'\\\\é'`, '\\é'],
    ['a backslash directly before an accent', `'\\é'`, 'é'],
    ['three backslashes before an accent', `'\\\\\\é'`, '\\é'],
    ['a backslash directly before an astral character', `'\\🎨'`, '🎨'],
    ['a regular expression', `/^\\é[à-ü]$/.test('éç')`, true],
    ['a comment', `/* é \\é */ 1 // ü`, 1],
  ])('keeps the value of %s', (_name, source, want) => {
    const out = asciiScript(source);
    // eslint-disable-next-line no-control-regex
    expect(out).toMatch(/^[\x00-\x7f]*$/);
    expect(runInNewContext(out)).toBe(want);
  });

  it('returns an ASCII script unchanged, line breaks and escapes included', () => {
    const source = "var a = \"x\\n\\\\\";\r\n\tvar b = '\\'';\n";
    expect(asciiScript(source)).toBe(source);
  });
});

describe('escapeFormatCharacters', () => {
  const ZWJ = '\u200d';

  it.each([
    ['raw', `'a${ZWJ}b'`, `'a\\u200db'`],
    ['directly after a backslash', `'a\\${ZWJ}b'`, `'a\\u200db'`],
    ['after an escaped backslash', `'a\\\\${ZWJ}b'`, `'a\\\\\\u200db'`],
    ['next to an escaped quote', `'\\'${ZWJ}'`, `'\\'\\u200d'`],
  ])('escapes one %s, and the string keeps its value', (_name, source, want) => {
    expect(escapeFormatCharacters(source)).toBe(want);
    expect(runInNewContext(want)).toBe(runInNewContext(source));
  });

  it('leaves everything else as written, accents in an XML literal included', () => {
    const source =
      "var x = <name>Zo\u00eb</name>; // \u{1F3A8} \\\u{1F3A8}\r\nvar b = '\\\\ \u00a0\\u200d';";
    expect(escapeFormatCharacters(source)).toBe(source);
  });
});

describe('jsNum', () => {
  it('passes finite numbers through', () => {
    expect(jsNum(3.14, 0)).toBe('3.14');
    expect(jsNum(-7, 0)).toBe('-7');
    expect(jsNum(0, 99)).toBe('0');
  });

  it('coerces numeric strings', () => {
    expect(jsNum('42', 0)).toBe('42');
  });

  it('falls back on NaN', () => {
    expect(jsNum(NaN, 99)).toBe('99');
    expect(jsNum('not a number', 12)).toBe('12');
  });

  it('falls back on Infinity / -Infinity', () => {
    expect(jsNum(Infinity, 5)).toBe('5');
    expect(jsNum(-Infinity, 5)).toBe('5');
  });

  it('coerces / falls back per Number()-cast semantics', () => {
    // jsNum's contract is "finite number passes through, else fallback."
    // The cast-to-number step lands per JS Number() semantics: Number(null)
    // is 0 and Number([]) is 0 — both finite, both pass through as '0'.
    // Number(undefined) and Number({}) are NaN — both hit the fallback.
    expect(jsNum(null, 1)).toBe('0');
    expect(jsNum([], 1)).toBe('0');
    expect(jsNum(undefined, 1)).toBe('1');
    expect(jsNum({}, 1)).toBe('1');
  });

  it('never returns a value with embedded characters that would break JSX', () => {
    // Synthesize a few adversarial inputs and verify the output is
    // a plain numeric literal.
    const bad = ['1; alert(1)', '1)//hack', '"; x = 1; "'];
    for (const input of bad) {
      const out = jsNum(input, 0);
      expect(out).toMatch(/^-?\d+(\.\d+)?$/);
    }
  });
});

describe('jsBool', () => {
  it('emits the canonical boolean literal', () => {
    expect(jsBool(true, false)).toBe('true');
    expect(jsBool(false, true)).toBe('false');
  });

  it('coerces "true" / "false" strings', () => {
    expect(jsBool('true', false)).toBe('true');
    expect(jsBool('false', true)).toBe('false');
  });

  it('falls back for any other value', () => {
    expect(jsBool(undefined, true)).toBe('true');
    expect(jsBool(null, false)).toBe('false');
    expect(jsBool(0, false)).toBe('false');
    expect(jsBool(1, false)).toBe('false');
    expect(jsBool('yes', false)).toBe('false');
    expect(jsBool({}, true)).toBe('true');
  });
});
