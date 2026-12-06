import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createGimpDocumentTools,
  EXPORT_SCHEMA_FOR_TESTS,
  EXPORT_FORMAT_EXTENSIONS,
} from '@editmamei/tools/gimp-document-tools.ts';
import { GimpError } from '@editmamei/backends/gimp/errors.ts';
import { makeGimpBackend } from '../fixtures/fake-gimp-session.ts';
import { callTool, assertToolShape } from '../fixtures/tool-helpers.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');

const scratchDir = mkdtempSync(join(tmpdir(), 'gimp-document-tools-test-'));
afterAll(() => rmSync(scratchDir, { recursive: true, force: true }));

/**
 * `requireAbsoluteGimpPath` (the tool layer's absolute-path gate every
 * gimp_* handler calls) defaults to `process.platform` when the handler
 * doesn't pass one explicitly — a real GIMP session only ever runs on the
 * host it started on, so there's no `platform` param to inject through a
 * tool schema the way `tool-helpers.test.ts` can inject it directly. These
 * tests exercise that gate through the real tool handlers, so every example
 * path must be absolute on WHATEVER platform the suite is actually running
 * on — a hardcoded Windows-style `C:/...` literal is not absolute under
 * POSIX and fails every one of these on a macOS CI runner.
 */
const absPath = (suffix: string): string =>
  process.platform === 'win32' ? `C:/${suffix}` : `/${suffix}`;

/**
 * An export is written under a dot-prefixed partial name beside its destination and renamed once
 * GIMP reports success, so the path sent to the bridge is that partial name.
 */
const sentPath = (name: string) => {
  const dot = name.lastIndexOf('.');
  const stem = name.slice(name.lastIndexOf('/') + 1, dot);
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return expect.stringMatching(
    new RegExp(String.raw`[\\/]\.${esc(stem)}\.partial-[0-9a-f]{8}${esc(name.slice(dot))}$`)
  );
};

describe('createGimpDocumentTools', () => {
  it('returns 4 well-formed tools with these names', () => {
    const gimp = makeGimpBackend();
    const tools = createGimpDocumentTools(gimp.asBackend());
    expect(tools.map((t) => t.tool.name).sort()).toEqual([
      'gimp_close_document',
      'gimp_export',
      'gimp_open_document',
      'gimp_save_xcf',
    ]);
    assertToolShape(tools);
  });

  describe('gimp_open_document', () => {
    it('requires file_path', async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_open_document', {});
      expect(result.isError).toBe(true);
      expect(gimp.calls).toHaveLength(0);
    });

    it('rejects a relative path before dispatching', async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_open_document', { file_path: 'photo.jpg' });
      expect(result.isError).toBe(true);
      expect(result.content?.[0]).toMatchObject({ type: 'text' });
      expect((result.content?.[0] as { text: string }).text).toMatch(/absolute/);
      expect(gimp.calls).toHaveLength(0);
    });

    it('dispatches open with path + precision, and reports the returned shape', async () => {
      const gimp = makeGimpBackend({
        result: {
          image: 7,
          width: 800,
          height: 600,
          base_type: 'rgb',
          precision: 'u8-non-linear',
          layers: ['Background'],
        },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_open_document', {
        file_path: absPath('photos/dog.jpg'),
        precision: '16',
      });
      expect(gimp.lastCall()).toEqual({
        op: 'open',
        args: { path: absPath('photos/dog.jpg'), precision: '16' },
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ image: 7, width: 800, height: 600 });
    });

    it("names the photo's color space in the summary, flagging a wide gamut", async () => {
      const gimp = makeGimpBackend({
        result: {
          image: 3,
          width: 4032,
          height: 3024,
          base_type: 'rgb',
          precision: 'u8-non-linear',
          color_profile: { space: 'display-p3', name: 'Display P3', wide_gamut: true },
          layers: ['Background'],
        },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_open_document', {
        file_path: absPath('photos/iphone.jpg'),
      });
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).toMatch(/u8-non-linear, Display P3 \(wider than sRGB\)\)/);
      expect(result.structuredContent?.color_profile).toEqual({
        space: 'display-p3',
        name: 'Display P3',
        wide_gamut: true,
      });
    });

    it('maps a gimp_unsupported_file bridge error through toolGimpErrorResult', async () => {
      const gimp = makeGimpBackend({
        throwFor: () =>
          new Error('gimp_unsupported_file: GIMP could not open this .dng file (no raw loader)'),
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_open_document', {
        file_path: absPath('photos/raw.dng'),
      });
      expect(result.isError).toBe(true);
      expect((result.content?.[0] as { text: string }).text).toContain('gimp_unsupported_file');
    });
  });

  describe('gimp_close_document', () => {
    it('requires image', async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_close_document', {});
      expect(result.isError).toBe(true);
      expect(gimp.calls).toHaveLength(0);
    });

    it('dispatches close with image', async () => {
      const gimp = makeGimpBackend({ result: { closed: 3 } });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_close_document', { image: 3 });
      expect(gimp.lastCall()).toEqual({ op: 'close', args: { image: 3 } });
      expect(result.structuredContent).toEqual({ closed: 3 });
    });
  });

  describe('gimp_save_xcf', () => {
    it('requires image and file_path', async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      expect(
        (await callTool(tools, 'gimp_save_xcf', { file_path: absPath('out.xcf') })).isError
      ).toBe(true);
      expect((await callTool(tools, 'gimp_save_xcf', { image: 1 })).isError).toBe(true);
      expect(gimp.calls).toHaveLength(0);
    });

    it('rejects a non-.xcf extension', async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_save_xcf', {
        image: 1,
        file_path: absPath('out.psd'),
      });
      expect(result.isError).toBe(true);
      expect((result.content?.[0] as { text: string }).text).toMatch(/\.xcf/);
      expect(gimp.calls).toHaveLength(0);
    });

    it("dispatches op 'export' with the .xcf path", async () => {
      const gimp = makeGimpBackend({ result: { path: absPath('out.xcf'), bytes: 1234 } });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_save_xcf', {
        image: 1,
        file_path: absPath('out.xcf'),
      });
      expect(gimp.lastCall()).toEqual({
        op: 'export',
        args: { image: 1, path: absPath('out.xcf') },
      });
      expect(result.structuredContent).toEqual({ path: absPath('out.xcf'), bytes: 1234 });
    });

    it('accepts an uppercase .XCF extension', async () => {
      const gimp = makeGimpBackend({ result: { path: absPath('OUT.XCF'), bytes: 10 } });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_save_xcf', {
        image: 1,
        file_path: absPath('OUT.XCF'),
      });
      expect(result.isError).toBeFalsy();
      expect(gimp.lastCall()).toEqual({
        op: 'export',
        args: { image: 1, path: absPath('OUT.XCF') },
      });
    });

    it('refuses to overwrite an existing file unless overwrite: true', async () => {
      const existingPath = join(scratchDir, 'existing.xcf');
      writeFileSync(existingPath, 'x');
      const gimp = makeGimpBackend({ result: { path: existingPath, bytes: 1 } });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const refused = await callTool(tools, 'gimp_save_xcf', { image: 1, file_path: existingPath });
      expect(refused.isError).toBe(true);
      expect(gimp.calls).toHaveLength(0);
      const allowed = await callTool(tools, 'gimp_save_xcf', {
        image: 1,
        file_path: existingPath,
        overwrite: true,
      });
      expect(allowed.isError).toBeFalsy();
      expect(gimp.calls).toHaveLength(1);
    });
  });

  describe('gimp_export writes through a partial file', () => {
    const folder = (name: string) => {
      const dir = mkdtempSync(join(scratchDir, `${name}-`));
      return dir;
    };

    it('renames the finished file onto the destination and reports that path', async () => {
      const dir = folder('ok');
      const dest = join(dir, 'out.jpg');
      writeFileSync(dest, 'old');
      const gimp = makeGimpBackend({
        resultFor: (_op, args) => {
          writeFileSync(args.path as string, 'new image');
          return { path: args.path, bytes: 9 };
        },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: dest,
        overwrite: true,
      });
      expect(result.isError).toBeFalsy();
      expect(readFileSync(dest, 'utf8')).toBe('new image');
      expect(readdirSync(dir)).toEqual(['out.jpg']);
      expect(result.structuredContent).toMatchObject({ path: dest, format: 'jpg' });
    });

    it('leaves nothing at the destination when GIMP fails after writing part of the file', async () => {
      const dir = folder('fail');
      const dest = join(dir, 'out.png');
      const gimp = makeGimpBackend({
        throwFor: (_op, args) => {
          writeFileSync(args.path as string, 'trunc');
          return new GimpError(
            'gimp_op_failed',
            `could not write ${basename(String(args.path))}: broken`
          );
        },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', { image: 1, file_path: dest });
      expect(result.isError).toBe(true);
      expect(readdirSync(dir)).toEqual([]);
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).toContain('could not write out.png');
      expect(text).not.toContain('partial');
    });

    it('says the disk is full, plainly', async () => {
      const dir = folder('full');
      const gimp = makeGimpBackend({
        throwFor: (_op, args) => {
          writeFileSync(args.path as string, 'trunc');
          return new GimpError('gimp_op_failed', 'could not write x.jpg: No space left on device');
        },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: join(dir, 'x.jpg'),
      });
      expect(result.isError).toBe(true);
      expect((result.content?.[0] as { text: string }).text).toContain('The disk is full');
      expect(readdirSync(dir)).toEqual([]);
    });

    it('keeps the partial file for the session to remove when the call stops waiting', async () => {
      const dir = folder('slow');
      const gimp = makeGimpBackend({
        throwFor: () => new GimpError('gimp_still_working', 'export is taking longer than 30 s'),
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: join(dir, 'slow.tif'),
      });
      expect(result.isError).toBe(true);
      expect(gimp.discarded).toEqual([]);
      expect(gimp.discardRequested).toHaveLength(1);
      expect(gimp.discardRequested[0]).toMatch(/\.slow\.partial-[0-9a-f]{8}\.tif$/);
      expect(existsSync(join(dir, 'slow.tif'))).toBe(false);
    });
  });

  describe('gimp_export', () => {
    it('requires file_path (image given alone)', async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', { image: 1 });
      expect(result.isError).toBe(true);
      expect(gimp.calls).toHaveLength(0);
    });

    it('requires image (file_path given alone)', async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', { file_path: absPath('out.jpg') });
      expect(result.isError).toBe(true);
      expect(gimp.calls).toHaveLength(0);
    });

    it("refuses a .xcf file_path (that is gimp_save_xcf's job)", async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.xcf'),
      });
      expect(result.isError).toBe(true);
      expect((result.content?.[0] as { text: string }).text).toMatch(/gimp_save_xcf/);
      expect(gimp.calls).toHaveLength(0);
    });

    it('refuses an extension outside the export formats before dispatching (the bridge would composite first)', async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      for (const name of ['out.bmp', 'out.gif', 'out']) {
        const result = await callTool(tools, 'gimp_export', { image: 1, file_path: absPath(name) });
        expect(result.isError, name).toBe(true);
        expect((result.content?.[0] as { text: string }).text).toMatch(
          /invalid_argument.*must end in .jpg/
        );
      }
      expect(gimp.calls).toHaveLength(0);
    });

    it('refuses an uppercase .XCF too', async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('OUT.XCF'),
      });
      expect(result.isError).toBe(true);
      expect((result.content?.[0] as { text: string }).text).toMatch(/gimp_save_xcf/);
      expect(gimp.calls).toHaveLength(0);
    });

    it('accepts an uppercase extension it supports (.JPG)', async () => {
      const gimp = makeGimpBackend({ result: { path: absPath('OUT.JPG'), bytes: 5 } });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('OUT.JPG'),
      });
      expect(result.isError).toBeFalsy();
      expect(gimp.lastCall().op).toBe('export');
    });

    it('forwards only jpeg-relevant options for a .jpg path', async () => {
      const gimp = makeGimpBackend({ result: { path: absPath('out.jpg'), bytes: 500 } });
      const tools = createGimpDocumentTools(gimp.asBackend());
      await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.jpg'),
        quality: 80,
        png_compression: 9, // should be dropped — irrelevant to jpeg
      });
      expect(gimp.lastCall()).toEqual({
        op: 'export',
        args: { image: 1, path: sentPath('out.jpg'), color_profile: 'keep', quality: 80 },
      });
    });

    it('forwards only png-relevant options (compression + bit_depth) for a .png path', async () => {
      const gimp = makeGimpBackend({ result: { path: absPath('out.png'), bytes: 500 } });
      const tools = createGimpDocumentTools(gimp.asBackend());
      await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.png'),
        png_compression: 5,
        bit_depth: 16,
        quality: 50, // irrelevant to png — should be dropped
      });
      expect(gimp.lastCall()).toEqual({
        op: 'export',
        args: {
          image: 1,
          path: sentPath('out.png'),
          color_profile: 'keep',
          compression: 5,
          bit_depth: 16,
        },
      });
    });

    it('forwards keep_alpha only when true, for png and webp', async () => {
      for (const name of ['out.png', 'out.webp']) {
        const gimp = makeGimpBackend({ result: { path: absPath(name), bytes: 500 } });
        const tools = createGimpDocumentTools(gimp.asBackend());
        await callTool(tools, 'gimp_export', {
          image: 1,
          file_path: absPath(name),
          keep_alpha: true,
        });
        expect(gimp.lastCall().args).toMatchObject({ keep_alpha: true });
        await callTool(tools, 'gimp_export', {
          image: 1,
          file_path: absPath(name),
          keep_alpha: false,
          overwrite: true,
        });
        expect(gimp.lastCall().args).not.toHaveProperty('keep_alpha');
      }
    });

    it('exports a .pdf with ppi forwarded and reports the print size', async () => {
      const gimp = makeGimpBackend({
        result: {
          path: absPath('poster.pdf'),
          bytes: 900,
          ppi: 300,
          print_width_in: 36,
          print_height_in: 24,
        },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('poster.pdf'),
        ppi: 300,
      });
      expect(result.isError).toBeFalsy();
      expect(gimp.lastCall().args).toMatchObject({ path: sentPath('poster.pdf'), ppi: 300 });
      expect(gimp.lastCall().args).not.toHaveProperty('quality');
      expect(result.structuredContent).toMatchObject({
        format: 'pdf',
        ppi: 300,
        print_width_in: 36,
        print_height_in: 24,
      });
      expect((result.content?.[0] as { text: string }).text).toContain(
        'Prints 36 x 24 in at 300 ppi'
      );
    });

    it('sends no ppi unless asked and refuses a ppi below 1', async () => {
      const gimp = makeGimpBackend({ result: { path: absPath('out.jpg'), bytes: 500 } });
      const tools = createGimpDocumentTools(gimp.asBackend());
      await callTool(tools, 'gimp_export', { image: 1, file_path: absPath('out.jpg') });
      expect(gimp.lastCall().args).not.toHaveProperty('ppi');
      const bad = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('b.jpg'),
        ppi: 0,
      });
      expect(bad.isError).toBe(true);
    });

    it('refuses ppi for a .webp, which stores no resolution, before reaching the bridge', async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('poster.webp'),
        ppi: 300,
      });
      expect(result.isError).toBe(true);
      expect((result.content?.[0] as { text: string }).text).toMatch(
        /\.webp stores no print resolution/
      );
      expect(gimp.calls).toHaveLength(0);
    });

    it("refuses color_profile 'adobe-rgb' for a .pdf before reaching the bridge", async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('poster.pdf'),
        color_profile: 'adobe-rgb',
      });
      expect(result.isError).toBe(true);
      expect(gimp.calls).toHaveLength(0);
    });

    it('refuses keep_alpha for jpeg and tiff before reaching the bridge', async () => {
      for (const name of ['out.jpg', 'out.jpeg', 'out.tif', 'out.tiff']) {
        const gimp = makeGimpBackend();
        const tools = createGimpDocumentTools(gimp.asBackend());
        const result = await callTool(tools, 'gimp_export', {
          image: 1,
          file_path: absPath(name),
          keep_alpha: true,
        });
        expect(result.isError, name).toBe(true);
        expect((result.content?.[0] as { text: string }).text).toMatch(
          /keep_alpha.*\.png or \.webp/
        );
        expect(gimp.calls).toHaveLength(0);
      }
    });

    it('forwards only tiff-relevant options (compression enum + bit_depth) for a .tif path', async () => {
      const gimp = makeGimpBackend({ result: { path: absPath('out.tif'), bytes: 500 } });
      const tools = createGimpDocumentTools(gimp.asBackend());
      await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.tif'),
        tiff_compression: 'lzw',
        bit_depth: 8,
      });
      expect(gimp.lastCall()).toEqual({
        op: 'export',
        args: {
          image: 1,
          path: sentPath('out.tif'),
          color_profile: 'keep',
          compression: 'lzw',
          bit_depth: 8,
        },
      });
    });

    it('forwards only webp-relevant options (quality + lossless) for a .webp path', async () => {
      const gimp = makeGimpBackend({ result: { path: absPath('out.webp'), bytes: 500 } });
      const tools = createGimpDocumentTools(gimp.asBackend());
      await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.webp'),
        quality: 70,
        lossless: true,
      });
      expect(gimp.lastCall()).toEqual({
        op: 'export',
        args: {
          image: 1,
          path: sentPath('out.webp'),
          color_profile: 'keep',
          quality: 70,
          lossless: true,
        },
      });
    });

    it('forwards only bit_depth for a .psd path', async () => {
      const gimp = makeGimpBackend({
        result: {
          path: absPath('out.psd'),
          bytes: 500,
          layers: 2,
          merged_groups: [],
          rasterized_text: [],
          may_blend_differently: [],
        },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.psd'),
        bit_depth: 16,
        quality: 50, // irrelevant to psd — should be dropped
        tiff_compression: 'lzw',
      });
      expect(gimp.lastCall()).toEqual({
        op: 'export',
        args: { image: 1, path: sentPath('out.psd'), color_profile: 'keep', bit_depth: 16 },
      });
    });

    it('reports the layered-export details for a .psd, naming what changed and what may look different', async () => {
      const report = {
        path: absPath('out.psd'),
        bytes: 12_345,
        layers: 4,
        merged_groups: ['Toned group'],
        rasterized_text: ['Title'],
        may_blend_differently: ['Glow', 'Shadow'],
      };
      const gimp = makeGimpBackend({ result: report });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.psd'),
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({ ...report, format: 'psd' });
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).toMatch(/layered PSD with 4 layers/);
      expect(text).toMatch(/"Toned group"/);
      expect(text).toMatch(/Text layers written as pixels.*"Title"/);
      expect(text).toMatch(/"Glow", "Shadow"/);
      expect(text).toMatch(/Metadata .* was stripped/);
    });

    it('leaves out the optional PSD notes when nothing was merged, rasterized or at risk', async () => {
      const gimp = makeGimpBackend({
        result: {
          path: absPath('out.psd'),
          bytes: 10,
          layers: 1,
          merged_groups: [],
          rasterized_text: [],
          may_blend_differently: [],
        },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.psd'),
      });
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).not.toMatch(/merged|Text layers|gamma/);
    });

    it('caps a long list of layer names in the PSD result text', async () => {
      const names = Array.from({ length: 13 }, (_, i) => `L${i}`);
      const gimp = makeGimpBackend({
        result: {
          path: absPath('out.psd'),
          bytes: 10,
          layers: 13,
          merged_groups: [],
          rasterized_text: [],
          may_blend_differently: names,
        },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.psd'),
      });
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).toMatch(/"L9" and 3 more/);
      expect(text).not.toMatch(/"L10"/);
      expect(result.structuredContent?.may_blend_differently).toEqual(names);
    });

    it('refuses to overwrite an existing file unless overwrite: true', async () => {
      const existingPath = join(scratchDir, 'existing.jpg');
      writeFileSync(existingPath, 'x');
      const gimp = makeGimpBackend({ result: { path: existingPath, bytes: 1 } });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const refused = await callTool(tools, 'gimp_export', { image: 1, file_path: existingPath });
      expect(refused.isError).toBe(true);
      expect(gimp.calls).toHaveLength(0);
    });

    it('forwards color_profile for every format, flat and layered', async () => {
      for (const name of ['out.jpg', 'out.png', 'out.webp', 'out.tif', 'out.psd']) {
        const gimp = makeGimpBackend({ result: { path: absPath(name), bytes: 1 } });
        const tools = createGimpDocumentTools(gimp.asBackend());
        await callTool(tools, 'gimp_export', {
          image: 1,
          file_path: absPath(name),
          color_profile: 'srgb',
        });
        expect(gimp.lastCall().args.color_profile, name).toBe('srgb');
      }
    });

    it('refuses an unknown color_profile before reaching the bridge', async () => {
      const gimp = makeGimpBackend();
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.jpg'),
        color_profile: 'display-p3',
      });
      expect(result.isError).toBe(true);
      expect(gimp.calls).toHaveLength(0);
    });

    it('reports an embedded wide-gamut profile in the text and structuredContent', async () => {
      const color_profile = {
        space: 'display-p3',
        name: 'Display P3',
        wide_gamut: true,
        embedded: true,
        converted_from: null,
      };
      const gimp = makeGimpBackend({
        result: { path: absPath('out.jpg'), bytes: 500, color_profile },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.jpg'),
      });
      expect(result.structuredContent).toEqual({
        path: absPath('out.jpg'),
        bytes: 500,
        format: 'jpg',
        color_profile,
      });
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).toMatch(/Color: Display P3 \(wider than sRGB\); the profile is embedded/);
    });

    it('reports a conversion to plain sRGB', async () => {
      const gimp = makeGimpBackend({
        result: {
          path: absPath('out.jpg'),
          bytes: 500,
          color_profile: {
            space: 'srgb',
            name: null,
            wide_gamut: false,
            embedded: false,
            converted_from: 'display-p3',
          },
        },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.jpg'),
        color_profile: 'srgb',
      });
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).toMatch(
        /Converted from Display P3 to sRGB; written as plain sRGB with no profile/
      );
    });

    it('reports the color sentence for a layered PSD too, and gray as plain gray', async () => {
      const gimp = makeGimpBackend({
        result: {
          path: absPath('out.psd'),
          bytes: 10,
          layers: 1,
          merged_groups: [],
          rasterized_text: [],
          may_blend_differently: [],
          color_profile: {
            space: 'gray',
            name: null,
            wide_gamut: false,
            embedded: false,
            converted_from: null,
          },
        },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.psd'),
      });
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).toMatch(
        /Color: grayscale; written with no profile, which viewers read as standard gray/
      );
    });

    it('names an unrecognised profile by its own name', async () => {
      const gimp = makeGimpBackend({
        result: {
          path: absPath('out.tif'),
          bytes: 10,
          color_profile: {
            space: 'other',
            name: 'Studio Monitor',
            wide_gamut: false,
            embedded: true,
            converted_from: null,
          },
        },
      });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.tif'),
      });
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).toMatch(/Color: "Studio Monitor"; the profile is embedded/);
    });

    it('reports format in structuredContent, derived from the extension (not the bridge)', async () => {
      const gimp = makeGimpBackend({ result: { path: absPath('out.png'), bytes: 500 } });
      const tools = createGimpDocumentTools(gimp.asBackend());
      const result = await callTool(tools, 'gimp_export', {
        image: 1,
        file_path: absPath('out.png'),
      });
      expect(result.structuredContent).toEqual({
        path: absPath('out.png'),
        bytes: 500,
        format: 'png',
      });
    });
  });
});

// ---------------------------------------------------------------------------
// gimp_export schema-bounds drift test — cross-checks the TS schema's export
// option bounds/enums against bridge/lib.py's constants and bridge/ops.py's
// `_export_stripped` validators, read as source text (the bridge is Python;
// this suite can't import it directly). Mirrors gimp-adjustment-tools.test.ts's
// drift test for the adjustment schema.
// ---------------------------------------------------------------------------
describe('gimp_export schema matches the bridge export options exactly', () => {
  const LIB_PY = readFileSync(
    join(REPO_ROOT, 'src', 'backends', 'gimp', 'bridge', 'lib.py'),
    'utf8'
  );
  const OPS_PY = readFileSync(
    join(REPO_ROOT, 'src', 'backends', 'gimp', 'bridge', 'ops.py'),
    'utf8'
  );

  it('previews, compare images and mask renders are written as sRGB: only op_export passes a color_profile', () => {
    expect(OPS_PY).toMatch(
      /def _export_stripped\(dup, path, options=None, color_profile='srgb', embed_srgb=False\):/
    );
    const calls = [...OPS_PY.matchAll(/(?<!def )_export_stripped\(([^)]*)\)/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThan(5);
    const withProfile = calls.filter((a) => a.split(',').length > 2);
    expect(withProfile).toEqual(["dup, path, args, color_profile, color_profile == 'srgb'"]);
  });

  it('flat exports set include-color-profile explicitly (GIMP defaults it to False)', () => {
    expect(OPS_PY).toMatch(
      /embedded = embed_srgb or not _has_builtin_profile\(dup\)\n[\s\S]*?cfg\.set_property\('include-color-profile', embedded\)/
    );
  });

  it("an export that names color_profile 'srgb' attaches and embeds the sRGB profile", () => {
    expect(OPS_PY).toMatch(
      /if embed_srgb and _has_builtin_profile\(dup\):\n[^\n]*\n\s+dup\.set_color_profile\(_builtin_profile_for\(dup\)\)/
    );
  });

  it('a layered PSD drops its ICC resource only when the image is in the built-in sRGB and sRGB was not named', () => {
    expect(OPS_PY).toMatch(
      /embedded = options\.get\('color_profile'\) == 'srgb' or not _has_builtin_profile\(dup\)\n\s+if not embedded:\n\s+_drop_psd_resource\(path, lib\.PSD_ICC_RESOURCE\)/
    );
  });

  it("EXPORT_FORMAT_EXTENSIONS matches lib.py EXPORT_FORMATS' + LAYERED_EXPORT_FORMATS' keys exactly (both directions)", () => {
    const extensions = ['EXPORT_FORMATS', 'LAYERED_EXPORT_FORMATS'].flatMap((table) => {
      const match = LIB_PY.match(new RegExp(`^${table} = \\{([^}]+)\\}`, 'ms'));
      expect(match, `${table} not found in lib.py`).toBeTruthy();
      const keys = [...match![1].matchAll(/'(\.[a-z]+)':/g)].map((m) => m[1]);
      expect(keys.length, table).toBeGreaterThan(0);
      return keys;
    });
    expect([...EXPORT_FORMAT_EXTENSIONS].sort()).toEqual([...extensions].sort());
  });

  it('bit_depth schema enum matches lib.py BIT_DEPTHS exactly', () => {
    expect(LIB_PY).toMatch(/BIT_DEPTHS = \(8, 16\)/);
    expect(EXPORT_SCHEMA_FOR_TESTS.properties?.bit_depth?.enum).toEqual([8, 16]);
  });

  it('tiff_compression schema enum matches lib.py TIFF_COMPRESSIONS exactly', () => {
    const match = LIB_PY.match(/TIFF_COMPRESSIONS = \(([^)]+)\)/);
    expect(match, 'TIFF_COMPRESSIONS not found in lib.py').toBeTruthy();
    const values = match![1].match(/'([a-z0-9_]+)'/g)!.map((s) => s.slice(1, -1));
    expect(values.length).toBeGreaterThan(0);
    expect(EXPORT_SCHEMA_FOR_TESTS.properties?.tiff_compression?.enum).toEqual(values);
  });

  it("png_compression bounds (0..9) match ops.py's validate_int_range for the png export branch", () => {
    expect(OPS_PY).toMatch(
      /validate_int_range\('compression', options\.get\('compression', 3\), 0, 9\)/
    );
    expect(EXPORT_SCHEMA_FOR_TESTS.properties?.png_compression?.minimum).toBe(0);
    expect(EXPORT_SCHEMA_FOR_TESTS.properties?.png_compression?.maximum).toBe(9);
  });

  it("quality bounds (1..100) match ops.py's JPEG branch (the tighter of the two formats that share this field)", () => {
    expect(OPS_PY).toMatch(/pct_to_unit\('quality', options\.get\('quality', 90\), 1\.0, 100\.0\)/);
    // WebP's own bound is looser (0..100) — the schema intentionally uses the
    // tighter JPEG bound (see the quality field's own description).
    expect(OPS_PY).toMatch(
      /validate_range\('quality', options\.get\('quality', 90\), 0\.0, 100\.0\)/
    );
    expect(EXPORT_SCHEMA_FOR_TESTS.properties?.quality?.minimum).toBe(1);
    expect(EXPORT_SCHEMA_FOR_TESTS.properties?.quality?.maximum).toBe(100);
  });

  it('color_profile schema enum matches lib.py COLOR_PROFILE_TARGETS exactly, default keep', () => {
    const match = LIB_PY.match(/COLOR_PROFILE_TARGETS = \(([^)]+)\)/);
    expect(match, 'COLOR_PROFILE_TARGETS not found in lib.py').toBeTruthy();
    const values = match![1].match(/'([a-z0-9-]+)'/g)!.map((s) => s.slice(1, -1));
    expect(EXPORT_SCHEMA_FOR_TESTS.properties?.color_profile?.enum).toEqual(values);
    expect(EXPORT_SCHEMA_FOR_TESTS.properties?.color_profile?.default).toBe('keep');
    expect(OPS_PY).toMatch(/args\.get\('color_profile', 'keep'\)/);
  });

  it('ppi bounds match lib.py MIN_PPI / MAX_PPI', () => {
    expect(LIB_PY).toMatch(/MIN_PPI = 1\.0\n/);
    expect(LIB_PY).toMatch(/MAX_PPI = 10000\.0\n/);
    expect(EXPORT_SCHEMA_FOR_TESTS.properties?.ppi?.minimum).toBe(1);
    expect(EXPORT_SCHEMA_FOR_TESTS.properties?.ppi?.maximum).toBe(10000);
  });

  it('lossless is a boolean schema field (webp-only; bridge reads it via a bare bool())', () => {
    expect(OPS_PY).toMatch(/bool\(options\.get\('lossless', False\)\)/);
    expect(EXPORT_SCHEMA_FOR_TESTS.properties?.lossless?.type).toBe('boolean');
  });
});
