#!/usr/bin/env bash
# Builds LibRaw's own sample programs `dcraw_emu` and `raw-identify` as WebAssembly, from the pinned source that
# SOURCE.md names. One build serves every platform. Needs the Emscripten SDK (the version in SOURCE.md) on PATH.
#
#   usage: build.sh <work folder>     (the four files land beside this script)
set -euo pipefail

VERSION=0.22.3
SHA256=789f3c33466210a1a0907f747a97c715d21bbf4af712f257fcbbd90111b227e4
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$1"
cd "$1"

[ -f src.tar.gz ] || curl -fsSL -o src.tar.gz "https://www.libraw.org/data/LibRaw-${VERSION}.tar.gz"
echo "$SHA256  src.tar.gz" | sha256sum -c -
tar -xzf src.tar.gz
cd "LibRaw-${VERSION}"

EMXX="$(command -v em++ || command -v em++.exe)"
EMBUILDER="$(command -v embuilder || command -v embuilder.exe)"
export EMXX
# zlib (deflate DNGs) and libjpeg (lossy DNGs) are in, as in the native programs. No OpenMP, GPL demosaic packs,
# RawSpeed or DNG SDK.
export FLAGS="-O3 -msimd128 -fwasm-exceptions -sSUPPORT_LONGJMP=wasm -I. -DUSE_JPEG -DUSE_JPEG8 -DUSE_ZLIB -DLIBRAW_NOTHREADS -DNO_LCMS -sUSE_LIBJPEG=1 -sUSE_ZLIB=1 -w"
# Fetched once, before the parallel part.
"$EMBUILDER" build libjpeg zlib

mkdir -p obj
find src -name '*.cpp' ! -name '*_ph.cpp' |
  xargs -P 6 -I{} bash -c '"$EMXX" $FLAGS -c "{}" -o "obj/$(echo "{}" | tr "/" "_").o"'

# The programs see a file system in memory only: none of Emscripten's ways to the real one is linked in, which
# tests/raw/sandbox.test.ts holds them to.
for prog in dcraw_emu raw-identify; do
  "$EMXX" $FLAGS "samples/$prog.cpp" obj/*.o -o "$HERE/$prog.mjs" \
    -sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=node -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 \
    -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=4GB -sSTACK_SIZE=5MB -sFORCE_FILESYSTEM \
    -sEXPORTED_RUNTIME_METHODS=FS,callMain
done
# The same bytes whichever system it was built on, as git keeps them.
sed -i 's/\r$//' "$HERE"/dcraw_emu.mjs "$HERE"/raw-identify.mjs
sha256sum "$HERE"/*.wasm "$HERE"/dcraw_emu.mjs "$HERE"/raw-identify.mjs
