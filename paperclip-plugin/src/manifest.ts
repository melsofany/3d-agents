import type { PaperclipPluginManifestV1 } from "@paperclipai/plugin-sdk";

// The bridge used to be its own Render service. Everything it did that Paperclip
// can host lives here: the schedule table, the job that enforces it, and the
// HTTP face the settings screen talks to.
const manifest: PaperclipPluginManifestV1 = {
  id: "com.alkhedivi.instinct-bridge",
  apiVersion: 1,
  version: "0.1.0",
  displayName: "Instinct bridge",
  description: "Duty hours for the Instinct agents, enforced by pausing and resuming them.",
  author: "Al Khedivi",
  categories: ["automation"],
  capabilities: [
    "api.routes.register",
    "jobs.schedule",
    "agents.read",
    "companies.read",
    "agents.pause",
    "agents.resume",
    "plugin.state.read",
    "plugin.state.write",
    "ui.page.register",
    "instance.settings.register",
    "database.namespace.read",
    "database.namespace.write",
    "database.namespace.migrate"
  ],
  entrypoints: { worker: "./dist/worker.js", ui: "./dist/ui" },
  database: {
    namespaceSlug: "instinct_bridge",
    migrationsDir: "migrations"
  },
  jobs: [
    {
      jobKey: "duty_tick",
      displayName: "Apply agent duty hours",
      description: "Pauses agents outside their window and resumes them inside it.",
      schedule: "*/5 * * * *"
    }
  ],
  apiRoutes: [
    {
      routeKey: "schedule.list",
      method: "GET",
      path: "/schedule",
      auth: "board",
      companyResolution: { from: "query", key: "companyId" },
      capability: "api.routes.register"
    },
    {
      routeKey: "schedule.save",
      method: "POST",
      path: "/schedule",
      auth: "board",
      companyResolution: { from: "query", key: "companyId" },
      capability: "api.routes.register"
    },
    {
      routeKey: "inbox",
      method: "GET",
      path: "/inbox",
      auth: "agent",
      companyResolution: { from: "agent", param: "agentId" },
      capability: "api.routes.register"
    },
    {
      routeKey: "reply",
      method: "POST",
      path: "/reply",
      auth: "agent",
      companyResolution: { from: "agent", param: "agentId" },
      capability: "api.routes.register"
    }
  ],
  ui: {
    slots: [
      {
        type: "settingsPage",
        id: "duty-hours",
        displayName: "مواعيد الوكلاء",
        exportName: "SettingsPage"
      }
    ]
  }
};

export default manifest;
