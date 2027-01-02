import type { Attachment } from './attachments';

/** What is in the message box and not sent yet. Here and not in the chat's screen, so that another screen can put words in it. */
export class Draft {
  text = $state('');
  files = $state<Attachment[]>([]);
  /** Files still being read; Send waits for them, so none is lost. */
  reading = $state(0);

  /** The words another screen put in the box last. */
  #added = '';

  /** Words that another screen puts in the box. They replace the last ones it put there; what the person wrote stays above. */
  add(words: string): void {
    if (!words) return;
    const own = this.#added && this.text.endsWith(this.#added) ? this.text.slice(0, -this.#added.length) : this.text;
    this.text = own.trim() ? `${own.trimEnd()}\n\n${words}` : words;
    this.#added = words;
  }

  /** Empties the box and returns what it held. */
  take(): { text: string; files: Attachment[] } {
    const out = { text: this.text, files: this.files };
    this.text = '';
    this.files = [];
    this.#added = '';
    return out;
  }
}

export const draft = new Draft();
