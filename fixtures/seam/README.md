# Seam fixtures

What programs built on this engine can rely on, as data, for the engine version they pin.
Each file is generated from the source. Don't edit them by hand.

| File | What it holds |
| --- | --- |
| `verbs.json` | The tools a community build lists: each verb's family, op field, ops and field names, its required fields, and its read-only, destructive and open-world hints. Pro ops are listed with the rest. |
| `errors.json` | The error result: `isError` and the message as the first text block on every failure, plus the `structuredContent` keys every verb refusal has. Also the verb error codes, and the classes telemetry reads from an error message. |
| `module-abi.json` | The module ABI range this engine loads: `host_min_abi` to `kernel_abi`. |

## Reading them

The files ship in the npm package, so a program that pins `editmamei` reads the copy for that
version:

```js
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const verbs = require('editmamei/fixtures/seam/verbs.json');
```

Removing a verb or op, or renaming an error code, changes a file here. A test that compares
its own expectations with these files fails when it moves to an engine version that drops
something it uses.

## Changing them

In the source repository, `tests/integration/seam-fixtures.test.ts` builds each file from the source and fails when the
checked-in copy differs. After a change to the surface, the error codes or the ABI, regenerate
with:

```
npm run fixtures:seam
```

and commit the result with the change.
