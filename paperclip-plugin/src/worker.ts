import { definePlugin, runWorker, type PluginApiRequestInput, type PluginApiResponse, type PluginContext } from "@paperclipai/plugin-sdk";
import { DEFAULT_SCHEDULE, isOnDuty, normalizeSchedule, TIMEZONE, type Schedule } from "./schedule.js";
import { QUEUE_TABLE } from "./queue.js";

// Per-agent duty hours, stored in plugin state and enforced by pausing and
// resuming the agent itself, so "outside the window" means the agent cannot run
// rather than merely being displayed as closed.

const NAMESPACE = "duty";

function json(status: number, body: unknown): PluginApiResponse {
  return { status, headers: { "content-type": "application/json" }, body };
}

// The api-route handler is a definition method, so the context it needs is the
// one setup() received.
let workerCtx: PluginContext | null = null;

async function readSchedule(ctx: PluginContext, companyId: string, agentId: string): Promise<Schedule> {
  const stored = await ctx.state.get({ scopeKind: "company", scopeId: companyId, namespace: NAMESPACE, stateKey: agentId });
  return stored ? normalizeSchedule(stored) : { ...DEFAULT_SCHEDULE };
}

async function writeSchedule(ctx: PluginContext, companyId: string, agentId: string, input: unknown): Promise<Schedule> {
  const schedule = normalizeSchedule(input);
  await ctx.state.set({ scopeKind: "company", scopeId: companyId, namespace: NAMESPACE, stateKey: agentId }, schedule);
  return schedule;
}

/** Put one agent in the state its window says it should be in. */
async function applyAgent(ctx: PluginContext, companyId: string, agentId: string, status: string, name: string): Promise<void> {
  const schedule = await readSchedule(ctx, companyId, agentId);
  const shouldWork = isOnDuty(schedule);
  const paused = status === "paused";
  if (shouldWork && paused) {
    await ctx.agents.resume(agentId, companyId);
    ctx.logger.info("resumed " + name + " (inside duty hours)");
  } else if (!shouldWork && !paused && status !== "terminated") {
    await ctx.agents.pause(agentId, companyId);
    ctx.logger.info("paused " + name + " (outside duty hours)");
  }
}

async function applyCompany(ctx: PluginContext, companyId: string): Promise<void> {
  const agents = await ctx.agents.list({ companyId, limit: 200 });
  for (const agent of agents) {
    if (agent.status === "terminated") continue;
    try {
      await applyAgent(ctx, companyId, agent.id, agent.status, agent.name);
    } catch (error) {
      ctx.logger.warn("duty hours: " + agent.name + ": " + String((error as Error).message || error));
    }
  }
}

async function schedulePayload(ctx: PluginContext, companyId: string) {
  const agents = await ctx.agents.list({ companyId, limit: 200 });
  const rows = [];
  for (const agent of agents) {
    if (agent.status === "terminated") continue;
    const schedule = await readSchedule(ctx, companyId, agent.id);
    rows.push({
      id: agent.id,
      name: agent.name,
      status: agent.status,
      adapterType: agent.adapterType,
      onDuty: isOnDuty(schedule),
      schedule
    });
  }
  return { timezone: TIMEZONE, now: Date.now(), agents: rows };
}

const plugin = definePlugin({
  async setup(ctx: PluginContext) {
    workerCtx = ctx;
    ctx.data.register("schedule", async (params) => {
      const companyId = String((params && (params as { companyId?: unknown }).companyId) || "");
      if (!companyId) return { timezone: TIMEZONE, agents: [] };
      return schedulePayload(ctx, companyId);
    });

    ctx.actions.register("save", async (params) => {
      const body = (params || {}) as { companyId?: string; agentId?: string; days?: unknown; from?: unknown; to?: unknown; always?: unknown };
      const companyId = String(body.companyId || "");
      const agentId = String(body.agentId || "").trim();
      if (!companyId) throw new Error("company_required");
      if (!agentId) throw new Error("agent_required");
      const agent = await ctx.agents.get(agentId, companyId);
      if (!agent) throw new Error("agent_not_found");
      const schedule = await writeSchedule(ctx, companyId, agentId, body);
      await applyAgent(ctx, companyId, agentId, agent.status, agent.name);
      return { id: agentId, name: agent.name, onDuty: isOnDuty(schedule), schedule };
    });

    ctx.jobs.register("duty_tick", async () => {
      const companies = await ctx.companies.list({ limit: 50 });
      for (const company of companies) await applyCompany(ctx, company.id);
    });
  },

  async onApiRequest(input: PluginApiRequestInput): Promise<PluginApiResponse> {
    const ctx = workerCtx;
    if (!ctx) return json(503, { error: "not_ready" });
    const companyId = input.companyId;

    if (input.routeKey === "schedule.list") {
      return json(200, await schedulePayload(ctx, companyId));
    }

    if (input.routeKey === "schedule.save") {
      const body = (input.body || {}) as { agentId?: string; days?: unknown; from?: unknown; to?: unknown; always?: unknown };
      const agentId = String(body.agentId || "").trim();
      if (!agentId) return json(400, { error: "agent_required" });
      const agent = await ctx.agents.get(agentId, companyId);
      if (!agent) return json(404, { error: "agent_not_found" });
      const schedule = await writeSchedule(ctx, companyId, agentId, body);
      await applyAgent(ctx, companyId, agentId, agent.status, agent.name);
      return json(200, { id: agentId, name: agent.name, onDuty: isOnDuty(schedule), schedule });
    }

    if (input.routeKey === "inbox") {
      const agentId = String(input.actor?.agentId || (input.query?.agentId as string) || "");
      if (!agentId) return json(400, { error: "agent_required" });
      const waitMs = Math.min(25000, Math.max(0, Number((input.query?.wait as string) || 0) * 1000));
      const deadline = Date.now() + waitMs;
      for (;;) {
        const rows = await ctx.db.query(
          "SELECT id, body, created_at FROM " + QUEUE_TABLE + " WHERE agent_id = $1 AND status = 'pending' ORDER BY created_at DESC LIMIT 5",
          [agentId]
        );
        if (rows.length || Date.now() >= deadline) {
          return json(200, {
            messages: rows.map((row) => ({ id: String(row.id), text: String(row.body), at: Number(row.created_at) })),
            pending: rows.length
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }

    if (input.routeKey === "reply") {
      const agentId = String(input.actor?.agentId || "");
      const body = (input.body || {}) as { messageId?: string; text?: string; final?: boolean };
      const messageId = String(body.messageId || "").trim();
      const text = String(body.text || "").trim();
      if (!agentId) return json(400, { error: "agent_required" });
      if (!messageId) return json(400, { error: "message_required" });
      if (!text) return json(400, { error: "text_required" });
      // One run produces one chat bubble. A reply is kept as final (the run
      // closes) unless the caller says final:false, which is how a quick
      // acknowledgement is marked so the real answer can still follow. Replies
      // are appended, never overwritten, so nothing a caller sends is lost.
      const status = body.final === false ? "done" : "final";
      const updated = await ctx.db.execute(
        "UPDATE " + QUEUE_TABLE + " SET status = $1, reply = CASE WHEN reply IS NULL OR reply = '' THEN $2 ELSE reply || chr(10) || chr(10) || $2 END, replied_at = $3 WHERE id = $4 AND agent_id = $5",
        [status, text, Date.now(), messageId, agentId]
      );
      if (!updated.rowCount) return json(404, { error: "message_not_found" });
      return json(200, { ok: true, state: "done", final: status === "final", messageId });
    }

    return json(404, { error: "unknown_route" });
  }
});

export default plugin;
runWorker(plugin, import.meta.url);
