// Shared shapes for the chat: the conversation, tools and the provider seam.

/** The editors a chat can name on its cards. */
export type EditorName = 'Photoshop' | 'GIMP' | 'PhotoCraft';

export interface ImagePart {
  /** base64, no data: prefix */
  data: string;
  mimeType: string;
}

/** A file the user attached to a message, as the conversation shows it (its content is in the message text or images). */
export interface AttachmentChip {
  name: string;
  kind: 'image' | 'text' | 'file' | 'document';
}

/** A PDF attached to a user message, for models that read PDFs. Its text is also in the message, as `framed`. */
export interface DocumentPart {
  name: string;
  /** The PDF, base64. */
  data: string;
  /** Exactly the framed text the message carries for it. */
  framed: string;
  /** Its page count, when known. */
  pages?: number;
}

/** Tokens a provider reports for one request: the prompt it read and the reply it wrote. */
export interface Usage {
  input: number;
  output: number;
  /** The part of `input` the provider read from its prompt cache, when it reports one (Ollama does not). */
  cached?: number;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** Set when the provider sent arguments that are not a JSON object; the loop reports it to the model instead of running the call. */
  invalid?: string;
  /**
   * Provider fields on the call that must go back unchanged with the next request (for example Gemini's
   * `extra_content` thought signature). Opaque to the app.
   */
  extra?: Record<string, unknown>;
  /** The saved provider that sent `extra`; it goes back only to that provider. */
  extraFrom?: string;
}

/** A panel (MCP Apps page) the chat shows under a tool result. */
export interface PanelRef {
  uri: string;
  toolName: string;
  input: Record<string, unknown>;
  result: { content?: unknown[]; structuredContent?: unknown; isError?: boolean };
}

export type ChatMsg =
  | {
      role: 'user';
      text: string;
      images?: ImagePart[];
      /** Came from a panel (updateModelContext or ui/message), not typed by the user. */
      fromPanel?: boolean;
      /** What the user typed, when `text` also carries attached files for the model. */
      shown?: string;
      /** The files attached to this message, shown as chips. */
      attachments?: AttachmentChip[];
      /** PDFs a model that reads them gets as documents (never saved with the chat). */
      documents?: DocumentPart[];
    }
  | {
      role: 'assistant';
      text: string;
      toolCalls: ToolCall[];
      error?: string;
      /** Provider fields on the reply that go back unchanged (for example OpenRouter's `reasoning_details`). */
      extra?: Record<string, unknown>;
      /** The saved provider that sent `extra`. */
      extraFrom?: string;
      /** A Plan-mode reply that proposes an edit plan: the chat offers "Go ahead" under it. */
      planned?: boolean;
    }
  | {
      role: 'tool';
      callId: string;
      name: string;
      args: Record<string, unknown>;
      /** The text the model is given. */
      text: string;
      images: ImagePart[];
      isError: boolean;
      /** running while the engine works on it */
      pending?: boolean;
      /** Set when the call needed the user's yes; the loop does not run the tool until it is 'allowed'. */
      approval?: { state: 'asking' | 'allowed' | 'denied'; destructive: boolean; everyTime?: boolean; outside?: boolean; writeOutside?: boolean; overwrite?: boolean; sidecar?: boolean; credits?: boolean; toAccount?: boolean };
      /** While a small tool's call asks: the verb's call it runs as, which is the one that was checked. Never saved. */
      runs?: { name: string; args: Record<string, unknown> };
      panel?: PanelRef;
      /** Set on a reopened saved chat: the panel is kept as data but never shown or run again. */
      panelClosed?: boolean;
      /** The tools this call made available (load_tools, or a call to a tool whose family was not loaded); see families.ts. */
      loaded?: string[];
    }
  /** A line shown in the conversation that the model never sees (step cap reached, stopped). */
  | { role: 'notice'; text: string };

/** A tool as the engine (or Connect) lists it. */
export interface ToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** `_meta.ui.resourceUri` (or the flat `ui/resourceUri`): the panel page this tool's result is drawn in. */
  panelUri?: string;
  /** `_meta['editmamei/family']`: set on every tool of the engine's verb surface (Engine 2), absent on the per-editor surface. */
  family?: string;
  /** The tool's MCP annotations as the engine lists them (a missing flag is not the same as false). */
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ProviderRequest {
  system: string;
  /** Conversation so far; notices are already removed. */
  messages: ChatMsg[];
  /** The tools the model can call now. */
  tools: ToolSpec[];
  /**
   * When tools load by family: every tool the chat can load, in a fixed order, and the names that start unloaded. A
   * provider that can declare tools up front and surface them later (Anthropic) sends all of them, so the request's
   * start stays the same as families load; the others send `tools`.
   */
  toolSet?: { all: ToolSpec[]; deferred: ReadonlySet<string> };
  signal: AbortSignal;
  /** Streamed text, as it arrives (one call with everything for providers that do not stream). */
  onText: (delta: string) => void;
}

export interface ProviderReply {
  text: string;
  toolCalls: ToolCall[];
  /**
   * 'length' when the model hit its token limit (often after long hidden thinking); 'refusal' when the provider's
   * safety checks declined the request (the reply is then empty); left out otherwise.
   */
  stopReason?: 'length' | 'refusal';
  /** A line for the person about this reply, shown in the conversation and never sent to a model. */
  notice?: string;
  /** Provider fields to keep on the assistant message and send back unchanged. */
  extra?: Record<string, unknown>;
  /** The saved provider that sent `extra`. */
  extraFrom?: string;
  /** The tokens the provider says this request used; left out when it does not say. */
  usage?: Usage;
}

export interface Provider {
  id: 'ollama' | 'anthropic' | 'openai-compatible';
  /** Whether images in tool results can be sent to the model. */
  sendsImages: boolean;
  complete(req: ProviderRequest): Promise<ProviderReply>;
}

export class CancelledError extends Error {
  constructor() {
    super('cancelled');
  }
}
