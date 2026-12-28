# Third-Party Notices

Editmamei includes software developed by third parties. Their
respective copyright notices and license terms are reproduced below as
required by their licenses.

---

## Open-Source Dependencies (bundled)

Editmamei's npm tarball bundles its runtime dependencies under
`node_modules/`, at the exact versions recorded in this repository's
`package-lock.json`, so an install resolves nothing from the registry. Each
bundled package keeps its own published files, including its license text and
any `NOTICE` file. The packages that publish no license file of their own are
listed below with their terms reproduced.

One bundled package is modified: `onnxruntime-web` ships without the WebAssembly
variants Editmamei never loads. Only `ort-wasm-simd-threaded.wasm` is kept.

To enumerate the dependency set and inspect each license, run from the
project root after `npm install`:

```
npx license-checker --production --summary
```

To extract the full license texts (e.g. for downstream redistribution or
internal review):

```
npx license-checker --production --out THIRD_PARTY_LICENSES.txt
```

### License Summary

The bundled runtime dependencies are licensed under MIT, Apache-2.0, ISC,
BSD-2-Clause, and BSD-3-Clause, all permissive and compatible with
redistribution. The build refuses to bundle a package under any other license.

### Apache-2.0 NOTICE Files

Section 4(d) of Apache 2.0 requires redistributors to preserve a work's
`NOTICE` contents. Any `NOTICE` file a bundled Apache-2.0 package publishes is
redistributed unchanged inside that package's directory under `node_modules/`.

### Packages without a license file of their own

These packages declare their license in `package.json` but publish no license
file, so the terms are reproduced here.

### `onnxruntime-web`

### `onnxruntime-common`

Both are part of ONNX Runtime (https://github.com/microsoft/onnxruntime),
licensed under the MIT License:

```
MIT License

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### `guid-typescript`

Published by its author as "nicolas"
(https://github.com/NicolasDeveloper/guid-typescript) under the ISC License,
as declared in its `package.json`:

```
ISC License

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

---

## Editmamei Desktop: every package the app is built from

The full list of the Rust crates and JavaScript packages in Editmamei Desktop and its render
helper, with each one's license text, is in
[`desktop/THIRD-PARTY-NOTICES.md`](desktop/THIRD-PARTY-NOTICES.md), generated from the lockfiles by
`desktop/scripts/third-party-notices.mjs`. The same file is published beside the installers at
https://downloads.editmamei.com/desktop/THIRD-PARTY-NOTICES.md.

---

## Editmamei Desktop: libraries in the app window

The Desktop app's window is built into one bundle, which keeps no license
comments, so the notices of the libraries it carries are reproduced here.

### `modern-screenshot` (MIT)

Takes the optional picture of the app window in "Report a problem".

```
The MIT License (MIT)

Copyright (c) 2021-present wxm

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

---

## Editmamei Desktop: bundled runtime and fonts

### Node.js runtime

The app carries a pinned Node.js release (downloaded from nodejs.org at build
time and checked against its published SHA-256 list) to run the engine, so it
does not depend on a Node.js install. Node.js is released under the MIT
license; the license file published with each release, which also lists the
licenses of the components built into the binary, is
<https://github.com/nodejs/node/blob/main/LICENSE>.

### LibRaw

The app carries LibRaw's own sample programs `dcraw_emu` and `raw-identify`
(LibRaw 0.22.3, unmodified), built to WebAssembly, to develop raw camera files.
LibRaw is released under the LGPL-2.1 or the CDDL-1.0, at your choice. The
source, the build script, both licenses and the components linked in (libjpeg,
zlib, and Emscripten's runtime with musl and libc++) are named in
`desktop/libraw/SOURCE.md`, which the app carries too. This software is based in
part on the work of the Independent JPEG Group.

### Fonts

The fonts that compose pages may use are bundled into the app, so they are never
downloaded on the user's machine. They come from the `google/fonts` repository
at the commit pinned in `desktop/fonts.lock`, and each family ships with its own
license file beside the font files.

- SIL Open Font License 1.1: Anton, Archivo Black, Bangers, Barlow Condensed,
  Bebas Neue, Bowlby One, Caveat, DM Sans, DM Serif Display, Fredoka, Inter,
  Lobster, Montserrat, Oswald, Pacifico, Playfair Display, Poppins, Press
  Start 2P, Righteous, Rubik, Shadows Into Light, Space Grotesk.
- Apache License 2.0: Luckiest Guy, Permanent Marker, Roboto Slab.

The app's own interface is set in Editmamei Wink, with Bricolage Grotesque for
letters it lacks. Both are under the SIL Open Font License 1.1, and
`desktop/src/assets/fonts/OFL.txt` carries their copyright notices and the
license. The installed app carries it too, as
`licenses/interface-fonts-OFL.txt`.

The app's render helper draws pages with the operating system's own webview, so
no browser is bundled.

---

## Bundled Machine-Learning Models

The local-vision ONNX model weights are also bundled in Editmamei's tarball
(under `dist/models/`) and redistributed with it, so their notices are
reproduced here. The models run entirely on-device; no image data is
transmitted. The ONNX runtime that executes them (`onnxruntime-web`, MIT) is a
bundled npm dependency covered by the section above.

### Ultraface (`ultraface-rfb-320.onnx`) — face detection

- **Upstream:** Ultra-Light-Fast-Generic-Face-Detector-1MB (version-RFB-320), by
  Linzaer (Fei Yu); distributed via the ONNX Model Zoo.
- **License:** MIT, in full below.
- Used to locate forward-facing faces. Returns bounding boxes only.

### D-FINE-S (`dfine-s-coco-quant.onnx`) — object detection

- **Upstream:** D-FINE ("Redefine Regression Task of DETRs as Fine-grained
  Distribution Refinement", Peng et al.), COCO-trained S variant; ONNX export +
  int8 quantization via the Hugging Face `onnx-community/dfine_s_coco-ONNX`
  repository.
- **License:** Apache-2.0. The upstream D-FINE repository's `NOTICE`/attribution
  terms (Apache-2.0 §4(d)) are preserved by reference to that source.
- Used to detect the 80 COCO object classes.

### MobileSAM (`mobile_sam_encoder.onnx`, `mobile_sam_decoder.onnx`) — outlining one thing

- **Upstream:** MobileSAM ("Faster Segment Anything: Towards Lightweight SAM for
  Mobile Applications", Zhang et al.; https://github.com/ChaoningZhang/MobileSAM),
  made from Segment Anything by Meta Platforms, Inc. and affiliates
  (https://github.com/facebookresearch/segment-anything), whose mask decoder it
  keeps, and TinyViT by Microsoft Corporation (https://github.com/microsoft/Cream),
  whose design its image encoder uses. ONNX export by Acly
  (https://huggingface.co/Acly/MobileSAM).
- **License:** MobileSAM and Segment Anything: Apache-2.0, in full below. TinyViT:
  MIT, in full below. The ONNX export is published as MIT, with no copyright line
  or license file of its own. Neither Apache-2.0 repository publishes a `NOTICE`
  file.
- **Changes:** both files were converted from 32-bit to 16-bit floating-point
  weights. Nothing else was changed.
- Used to turn a box or a point into the outline of the thing there.

### License texts for the models

Apache License 2.0 (D-FINE, MobileSAM, Segment Anything):

```text
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright [yyyy] [name of copyright owner]

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

MIT License (Ultraface):

```text
MIT License

Copyright (c) 2019 linzai

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

MIT License (TinyViT):

```text
MIT License
Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE
```

### Separately licensed modules

The Pro module is delivered as its own artifact and bundles additional third-party
models. Redistribution obligations follow the artifact that carries the files, so
those notices and their full license texts ship **inside the Pro module**, beside
its manifest, rather than being enumerated here.

---

## Trademarks

"Adobe" and "Photoshop" are registered trademarks of Adobe Inc. This product
is not affiliated with, endorsed by, or sponsored by Adobe Inc. References to
Adobe products are made solely for the purpose of identifying compatibility
and interoperability.

All other trademarks are the property of their respective owners.

---
