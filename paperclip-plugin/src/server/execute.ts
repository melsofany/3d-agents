import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { selectPaperclipPromptSections } from "@paperclipai/adapter-utils/server-utils";
import { newId, QUEUE_TABLE } from "../queue.js";

// One Paperclip run = one prompt into the queue, one answer back.
//
// The prompt row is written to Paperclip's own Postgres (the same database the
// plugin reads), the Instinct poller picks it up through the plugin's inbox
// route, and this function waits for the answer. On timeout the run fails with
// `instinct_timeout` and the row stays pending, so a late answer is still
// delivered rather than lost.

type Config = Record<string, unknown>;

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function slugFor(config: Config, model: string): string {
  const explicit = str(config.agentSlug);
  if (explicit) return explicit.toLowerCase();
  const tail = model.includes("/") ? model.split("/").pop() || "" : model;
  return tail.trim().toLowerCase();
}

function promptFrom(context: Record<string, unknown>): string {
  // Paperclip does not hand an adapter a plain "prompt" string: the turn lives
  // in the wake payload plus the rendered task markdown. Reading only the old
  // keys produced the constant fallback below, so the mailbox never saw what
  // the person actually wrote.
  let wakePrompt = "";
  let taskContextNote = "";
  try {
    const sections = selectPaperclipPromptSections(context, { includeCommunicationGuidance: true });
    wakePrompt = sections.wakePrompt || "";
    taskContextNote = sections.taskContextNote || "";
  } catch {
    wakePrompt = "";
    taskContextNote = "";
  }
  const wake = (context.paperclipWake || {}) as Record<string, unknown>;
  const reason = str(wake.reason) || str(context.wakeReason) || "";
  const body = [str(context.taskBody), str(context.taskTitle)].filter(Boolean).join("\n\n");
  const text = [wakePrompt, taskContextNote, body, str(context.prompt), str(context.message), str(context.instructions)]
    .filter(Boolean).join("\n\n").trim();
  if (!text) return "[AUTOMATED" + (reason ? ": " + reason : "") + "] Continue your work. (no user message in this run's context)";
  return "[source: " + (reason || "run") + "]\n\n" + text;
}

const ACK_GRACE_MS = 45000;
const ACK_WORDS = ["\u062a\u0645", "\u062a\u0645\u0627\u0645", "\u0623\u0648\u0643\u064a", "\u0627\u0648\u0643\u064a", "\u0623\u0648\u0643", "\u062d\u0627\u0636\u0631", "\u0648\u0635\u0644\u062a", "\u0648\u0635\u0644\u062a\u0646\u064a", "\u0645\u0627\u0634\u064a", "ok", "okay", "done", "received"];

function looksLikeAck(text: string): boolean {
  const last = (text.split(/\n+/).filter((line) => line.trim()).pop() || "").trim();
  if (!last || last.length > 30) return false;
  const first = last.split(/[\s\u060c,.:!?]+/)[0].toLowerCase();
  return ACK_WORDS.indexOf(first) !== -1;
}

async function pool() {
  const { default: pg } = await import("pg");
  const connectionString = process.env.DATABASE_URL || process.env.PAPERCLIP_DATABASE_URL;
  if (!connectionString) throw new Error("no_database: DATABASE_URL is not set");
  return new pg.Pool({ connectionString, max: 2 });
}

export async function execute(ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> {
  const config = (ctx.config || {}) as Config;
  const agentId = str(ctx.agent?.id);
  const timeoutSec = Number(config.timeoutSec ?? 120);
  const text = promptFrom(ctx.context || {});
  const messageId = newId();

  if (!agentId) {
    return { exitCode: 1, signal: null, timedOut: false, errorMessage: "no_agent_id", errorCode: "no_agent_id" };
  }

  let db: Awaited<ReturnType<typeof pool>> | null = null;
  try {
    db = await pool();
    await db.query(
      `INSERT INTO ${QUEUE_TABLE} (id, agent_id, body, status, created_at) VALUES ($1, $2, $3, 'pending', $4)`,
      [messageId, agentId, text, Date.now()]
    );
    ctx.onLog?.("stdout", "queued " + messageId + " for agent " + agentId + "\n");

    const deadline = Date.now() + Math.max(15, timeoutSec) * 1000;
    // A run gets one chat bubble, so a reply that is only an acknowledgement
    // ("تم") must not close it: the real answer usually follows seconds later
    // and would otherwise be written to the row after nobody is listening.
    let lastReply = "";
    let ackGraceUntil = 0;
    const answer = (reply: string) => {
      ctx.onLog?.("stdout", reply + "\n");
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        summary: reply,
        resultJson: { finalResponse: { disposition: "final", text: reply } }
      };
    };
    while (Date.now() < deadline) {
      const res = await db.query(`SELECT status, reply FROM ${QUEUE_TABLE} WHERE id = $1`, [messageId]);
      const row = res.rows[0] as { status?: string; reply?: string | null } | undefined;
      const reply = row && row.reply ? String(row.reply) : "";
      if (reply && reply !== lastReply) {
        lastReply = reply;
        // a new reply restarts the wait; only a final, non-acknowledgement reply closes the run
        ackGraceUntil = 0;
      }
      if (lastReply) {
        const isFinal = row?.status === "final";
        const isAck = looksLikeAck(lastReply);
        if (isFinal && !isAck) return answer(lastReply);
        if (!ackGraceUntil) ackGraceUntil = Date.now() + ACK_GRACE_MS;
        if (Date.now() >= ackGraceUntil || Date.now() + 2000 >= deadline) return answer(lastReply);
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    if (lastReply) return answer(lastReply);
    const message = "instinct_timeout: no answer from the Instinct agent within " + timeoutSec + "s (message " + messageId + " is still pending)";
    ctx.onLog?.("stderr", message + "\n");
    return { exitCode: 1, signal: null, timedOut: true, errorMessage: message, errorCode: "instinct_timeout" };
  } catch (error) {
    const message = "queue_error: " + String((error as Error).message || error);
    ctx.onLog?.("stderr", message + "\n");
    return { exitCode: 1, signal: null, timedOut: false, errorMessage: message, errorCode: "queue_error" };
  } finally {
    if (db) await db.end().catch(() => undefined);
  }
}
