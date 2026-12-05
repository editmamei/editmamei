// A tool call a panel makes passes the same approval check as one the model makes.
import type { ApprovalNeed } from './tools';
import type { ChatMsg, ToolCall } from './types';

export type ToolCard = Extract<ChatMsg, { role: 'tool' }>;

export interface PanelCallGate {
  needsApproval: (call: ToolCall) => ApprovalNeed | null | Promise<ApprovalNeed | null>;
  /** Asks the user; resolves true to run the call. */
  approve: (call: ToolCall, signal: AbortSignal) => Promise<boolean>;
  /** Shows the approval card while the question is open; the returned function removes it. */
  show: (card: ToolCard) => () => void;
}

/** True when the call may run: no approval needed, or the user allowed it. */
export async function gatePanelCall(call: ToolCall, gate: PanelCallGate, signal: AbortSignal): Promise<boolean> {
  const need = await gate.needsApproval(call);
  if (signal.aborted) return false;
  if (!need) return true;
  const card: ToolCard = {
    role: 'tool',
    callId: call.id,
    name: call.name,
    args: call.args,
    text: '',
    images: [],
    isError: false,
    pending: true,
    approval: { state: 'asking', destructive: need.destructive, everyTime: need.everyTime, outside: need.outside }
  };
  const hide = gate.show(card);
  try {
    return await gate.approve(call, signal);
  } catch {
    return false;
  } finally {
    hide();
  }
}
