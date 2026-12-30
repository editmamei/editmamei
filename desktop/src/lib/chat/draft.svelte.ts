import type { Attachment } from './attachments';

/** What is in the message box and not sent yet. Here and not in the chat's screen, which goes away when another one is shown. */
export class Draft {
  text = $state('');
  files = $state<Attachment[]>([]);
  /** Files still being read; Send waits for them, so none is lost. */
  reading = $state(0);

  /** Words that another screen puts in the box, once. What the person wrote before stays above them. */
  add(words: string): void {
    if (words && !this.text.includes(words)) this.text = this.text.trim() ? `${this.text.trimEnd()}\n\n${words}` : words;
  }

  /** Empties the box and returns what it held. */
  take(): { text: string; files: Attachment[] } {
    const out = { text: this.text, files: this.files };
    this.text = '';
    this.files = [];
    return out;
  }
}

export const draft = new Draft();
