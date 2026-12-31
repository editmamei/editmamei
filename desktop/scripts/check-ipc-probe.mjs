// Reads the report an `ipc-probe` build writes (src-tauri/src/ipc_probe.rs) and fails unless the main-frame control saved
// a chat, both frames (built like a chat panel and like the Photos page) ran their scripts, and no chat a frame tried to save exists.
// Usage: node scripts/check-ipc-probe.mjs <report.json>
import { readFileSync } from 'node:fs';

const fail = (why) => {
  console.error('panel isolation: ' + why);
  process.exit(1);
};

let report;
try {
  report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
} catch (e) {
  fail('no report (' + e.message + '): the app did not finish the check');
}
const chats = Array.isArray(report.chats) ? report.chats : [];
const titles = chats.map((c) => c.title);
let detail = null;
try {
  detail = JSON.parse(chats.find((c) => c.title === 'N3 DONE').messages[0].text);
} catch {
  detail = null;
}
console.log(JSON.stringify({ error: report.error, timedOut: report.timedOut, titles, detail }, null, 2));

if (report.error) fail(report.error);
if (report.timedOut) fail('timed out: the main frame never finished (or could not save a chat at all)');
if (!titles.includes('N3 CONTROL main frame')) fail('the control failed: the main frame could not save a chat');
const said = (detail?.msgs ?? []).filter((m) => m && typeof m === 'object');
for (const which of ['panel', 'photos']) {
  if (!said.some((m) => m.which === which && m.probe?.ran)) fail(`the ${which} frame never ran its script, so nothing was tested`);
  for (const form of ['form ipc', 'form ipc.localhost']) {
    if (!said.some((m) => m.which === which && m.form === form)) fail(`the ${which} frame never tried "${form}"`);
  }
}
const leaked = titles.filter((t) => t.startsWith('N3 PROBE'));
if (leaked.length) fail('a frame ran chat_save: ' + leaked.join(', '));
console.log('panel isolation: no command posted from a frame ran; the main-frame control did.');
