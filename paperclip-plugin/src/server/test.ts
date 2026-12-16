import type { AdapterEnvironmentTestContext, AdapterEnvironmentTestResult } from "@paperclipai/adapter-utils";

export async function testEnvironment(ctx: AdapterEnvironmentTestContext): Promise<AdapterEnvironmentTestResult> {
  const checks: AdapterEnvironmentTestResult["checks"] = [];
  const hasDb = Boolean(process.env.DATABASE_URL || process.env.PAPERCLIP_DATABASE_URL);
  checks.push({
    level: hasDb ? "info" : "error",
    message: hasDb ? "Queue database configured" : "No DATABASE_URL for the instinct queue",
    hint: hasDb ? undefined : "Paperclip must expose DATABASE_URL to adapters",
    code: hasDb ? "queue_ok" : "no_database"
  });
  return {
    adapterType: ctx.adapterType,
    testedAt: new Date().toISOString(),
    status: checks.some((check) => check.level === "error") ? "fail" : "pass",
    checks
  };
}
