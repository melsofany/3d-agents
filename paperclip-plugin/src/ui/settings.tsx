import * as React from "react";
import { useHostContext, usePluginAction, usePluginData, usePluginToast } from "@paperclipai/plugin-sdk/ui";

// The duty-hours screen, in Arabic and RTL, inside Paperclip.
// Reads data key "schedule", saves through action key "save".

type Schedule = { days: string[]; from: string; to: string; always: boolean };
type Row = { id: string; name: string; status: string; onDuty: boolean; schedule: Schedule };
type Payload = { timezone: string; agents: Row[] };

const DAYS: Array<[string, string]> = [
  ["sun", "الأحد"], ["mon", "الاثنين"], ["tue", "الثلاثاء"], ["wed", "الأربعاء"],
  ["thu", "الخميس"], ["fri", "الجمعة"], ["sat", "السبت"]
];

const CARD: React.CSSProperties = { border: "1px solid #e5e7eb", borderRadius: 14, padding: 16, marginBottom: 14, background: "#fff" };

function chipStyle(on: boolean): React.CSSProperties {
  return {
    border: on ? "1px solid #2563eb" : "1px solid #d1d5db",
    background: on ? "#eff6ff" : "#fff",
    color: on ? "#1d4ed8" : "#374151",
    borderRadius: 999, padding: "6px 12px", marginInlineStart: 6, cursor: "pointer", fontSize: 13
  };
}

function AgentCard({ row, companyId }: { row: Row; companyId: string }) {
  const save = usePluginAction("save");
  const toast = usePluginToast();
  const [days, setDays] = React.useState<string[]>(row.schedule.days);
  const [from, setFrom] = React.useState(row.schedule.from === "24:00" ? "00:00" : row.schedule.from);
  const [to, setTo] = React.useState(row.schedule.to === "24:00" ? "23:59" : row.schedule.to);
  const [always, setAlways] = React.useState(row.schedule.always);
  const [onDuty, setOnDuty] = React.useState(row.onDuty);
  const [busy, setBusy] = React.useState(false);

  function toggle(key: string) {
    setDays((current) => (current.indexOf(key) >= 0 ? current.filter((day) => day !== key) : [...current, key]));
  }

  async function submit() {
    setBusy(true);
    try {
      const saved = (await save({ companyId, agentId: row.id, days, from, to, always })) as { onDuty?: boolean };
      setOnDuty(Boolean(saved && saved.onDuty));
      toast({ title: "اتحفظ — " + row.name, tone: "success" });
    } catch (error) {
      toast({ title: "مش اتحفظ", body: String((error as Error).message || error), tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={CARD}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 16 }}>{row.name}</div>
          <div style={{ color: "#6b7280", fontSize: 12 }}>{row.status}</div>
        </div>
        <span style={{ borderRadius: 999, padding: "4px 10px", fontSize: 12, background: onDuty ? "#dcfce7" : "#fee2e2", color: onDuty ? "#166534" : "#991b1b" }}>
          {onDuty ? "في وقت العمل" : "خارج وقت العمل"}
        </span>
      </div>

      <div style={{ marginTop: 12, display: "flex", flexWrap: "wrap", gap: 6, opacity: always ? 0.45 : 1 }}>
        {DAYS.map(function (pair) {
          return (
            <button key={pair[0]} type="button" disabled={always} onClick={() => toggle(pair[0])} style={chipStyle(days.indexOf(pair[0]) >= 0)}>
              {pair[1]}
            </button>
          );
        })}
      </div>

      <div style={{ marginTop: 12, display: "flex", gap: 16, alignItems: "center", opacity: always ? 0.45 : 1 }}>
        <label style={{ fontSize: 13 }}>
          من <input type="time" value={from} disabled={always} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label style={{ fontSize: 13 }}>
          إلى <input type="time" value={to} disabled={always} onChange={(event) => setTo(event.target.value)} />
        </label>
        <label style={{ fontSize: 13 }}>
          <input type="checkbox" checked={always} onChange={(event) => setAlways(event.target.checked)} /> ٢٤ ساعة (دايمًا شغال)
        </label>
      </div>

      <button type="button" onClick={submit} disabled={busy} style={{ marginTop: 14, width: "100%", padding: "10px 0", borderRadius: 10, border: "none", background: "#2563eb", color: "#fff", fontWeight: 600, cursor: "pointer" }}>
        {busy ? "بيتحفظ…" : "حفظ"}
      </button>
    </div>
  );
}

export function SettingsPage() {
  const host = useHostContext();
  const companyId = host.companyId || "";
  const result = usePluginData<Payload>("schedule", { companyId });
  const agents = (result.data && result.data.agents) || [];
  return (
    <div dir="rtl" style={{ fontFamily: "system-ui, -apple-system, 'Segoe UI', Tahoma, sans-serif", padding: 8, maxWidth: 720 }}>
      <h2 style={{ margin: "0 0 4px" }}>مواعيد الوكلاء</h2>
      <p style={{ margin: "0 0 16px", color: "#6b7280", fontSize: 13 }}>
        غيّر أيام وساعات عمل أي وكيل، واضغط حفظ. التغيير بيسري على Paperclip فورًا: الوكيل بيتوقف بره المواعيد ويرجع جواها.
      </p>
      {result.loading ? <p style={{ color: "#6b7280" }}>بيحمّل…</p> : null}
      {result.error ? <p style={{ color: "#b91c1c" }}>مش قادر أقرأ المواعيد: {result.error.message}</p> : null}
      {agents.map(function (row) {
        return <AgentCard key={row.id} row={row} companyId={companyId} />;
      })}
      <button type="button" onClick={() => result.refresh()} style={{ background: "none", border: "none", color: "#2563eb", cursor: "pointer", fontSize: 13 }}>
        تحديث
      </button>
    </div>
  );
}

export default SettingsPage;
