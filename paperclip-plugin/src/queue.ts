// The queue both halves share: the adapter writes a prompt, the Instinct poller
// reads it and writes the answer back. It lives in Paperclip's own database, so
// there is no extra service and no extra credential.

export interface QueueRow {
  id: string;
  agent_id: string;
  body: string;
  status: "pending" | "done";
  reply: string | null;
  created_at: number;
  replied_at: number | null;
}

export const QUEUE_TABLE = "plugin_instinct_bridge_a6fe7fd95e.instinct_queue";

export function newId(): string {
  return "iq_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}
