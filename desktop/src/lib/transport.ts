import { deserializeMessage, serializeMessage } from '@modelcontextprotocol/client';
import type { JSONRPCMessage, Transport } from '@modelcontextprotocol/client';

/** The byte pipe underneath: one string per line, in both directions. */
export interface LineIO {
  /** Send one line (no trailing newline). */
  send(line: string): Promise<void>;
  /** Subscribe to incoming lines; returns an unsubscribe function. */
  onLine(cb: (line: string) => void): Promise<() => void>;
  /** Subscribe to the pipe closing (child exited); returns an unsubscribe function. */
  onExit(cb: () => void): Promise<() => void>;
  /** Start the underlying process / pipe. */
  start(): Promise<void>;
  /** Stop it. */
  stop(): Promise<void>;
}

/** MCP transport framing newline-delimited JSON-RPC over a LineIO. */
export class LineTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private unsubs: Array<() => void> = [];
  private closed = false;

  constructor(private readonly io: LineIO) {}

  async start(): Promise<void> {
    // Subscribe before starting the process so the first lines are never lost.
    this.unsubs.push(
      await this.io.onLine((line) => this.handleLine(line)),
      await this.io.onExit(() => this.finish())
    );
    await this.io.start();
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.closed) throw new Error('transport is closed');
    await this.io.send(serializeMessage(message).replace(/\r?\n$/, ''));
  }

  async close(): Promise<void> {
    if (this.closed) return;
    await this.io.stop();
    this.finish();
  }

  private handleLine(line: string): void {
    const text = line.trim();
    if (!text) return;
    let message: JSONRPCMessage;
    try {
      message = deserializeMessage(text);
    } catch (e) {
      // Non-JSON on stdout is reported, never fatal (a stray log line must not kill the session).
      this.onerror?.(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    this.onmessage?.(message);
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.onclose?.();
  }
}
