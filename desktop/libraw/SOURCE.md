# LibRaw as WebAssembly

The raw decoder for photos that come from elsewhere (Remote control). It is LibRaw's own sample programs, `dcraw_emu` and
`raw-identify`, unmodified and built to WebAssembly, so that a fault in them stays in their own memory. `run.mjs` is ours: it
runs one of them in a worker thread, with one file in and one file out.

- LibRaw 0.22.3: https://www.libraw.org/data/LibRaw-0.22.3.tar.gz, SHA-256
  `789f3c33466210a1a0907f747a97c715d21bbf4af712f257fcbbd90111b227e4`. License: LGPL-2.1 or CDDL-1.0, at the user's choice
  (`COPYRIGHT`, `LICENSE.LGPL`, `LICENSE.CDDL` beside this file). The GPL demosaic packs are not in it.
- Built 2026-12-23 by `build.sh` with Emscripten 7.0.5. It links in libjpeg 9f ("This software is based in part on the work of
  the Independent JPEG Group"), zlib 1.4 (zlib license), and Emscripten's runtime with musl and LLVM's libc++ (MIT, and Apache-2.0
  with the LLVM exception).
- To rebuild: run `build.sh`, then put the new sums here. `tests/raw/sandbox.test.ts` compares them.

```
fa8a562e43d93adcf1263101f855d17441baeef9863297f426971f070c299bbe  dcraw_emu.mjs
8f7ed83a8244d9ce9738068afad66d14c4de4fe494db8f41d63d6e1b6f8900cc  dcraw_emu.wasm
fb31c3c4a4aaf09a9dced535bc7ca581043c07dad5f726c0188da60e0807a074  raw-identify.mjs
9809702d77791d340c7d25c79c9af1db401ade3ba6ab7c45ff69369f8806468d  raw-identify.wasm
```
