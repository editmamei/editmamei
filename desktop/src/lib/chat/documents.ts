// PDFs in the conversation. A PDF's text is always in its message, framed like any attached file, so every model can
// read it. A model that reads PDFs gets the newest message's PDFs as documents instead (layout, pictures and scanned
// pages included), with their text swapped for a one-line note; older ones stay as text, so a long chat doesn't
// resend every PDF on every step.
import type { ChatMsg, DocumentPart } from './types';

/** The line that stands in for a PDF's text when the PDF itself is sent. */
export const pdfSentNote = (name: string): string => `[${name} is attached to this message as a PDF document.]`;

/** The newest user message that carries PDFs, or -1. */
export function newestDocIndex(messages: readonly ChatMsg[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && m.documents?.length) return i;
  }
  return -1;
}

/** The message text with each PDF's framed text swapped for its note. */
export function textWithoutPdfText(text: string, documents: readonly DocumentPart[]): string {
  let out = text;
  for (const d of documents) {
    const at = out.indexOf(d.framed);
    if (at >= 0) out = out.slice(0, at) + pdfSentNote(d.name) + out.slice(at + d.framed.length);
  }
  return out;
}
