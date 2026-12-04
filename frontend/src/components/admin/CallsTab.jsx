// Admin → Video Calls: call logs with duration, coins spent and in-call chat.
import { useEffect, useState } from "react";
import { adminApi } from "@/lib/adminApi";

const fmt = (s = 0) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const when = (iso) => (iso ? new Date(iso).toLocaleString() : "—");

export const CallsTab = () => {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  const [detail, setDetail] = useState(null);

  useEffect(() => { adminApi.get("/admin/calls").then(({ data }) => setData(data)).catch(() => setData({ calls: [], totals: {} })); }, []);
  const toggle = async (id) => {
    if (open === id) return setOpen(null);
    setOpen(id); setDetail(null);
    const { data } = await adminApi.get(`/admin/calls/${id}`);
    setDetail(data);
  };
  if (!data) return <p className="text-muted-foreground">Loading…</p>;
  const tot = data.totals || {};

  return (
    <div data-testid="admin-calls-tab" className="space-y-3">
      <h3 className="font-display font-bold text-lg">Video Calls</h3>
      <div className="grid grid-cols-3 gap-2 text-center">
        {[["Calls", tot.n || 0], ["Minutes", Math.round((tot.seconds || 0) / 60)], ["Coins", tot.coins || 0]].map(([l, v]) => (
          <div key={l} className="p-3 rounded-2xl bg-card border border-border">
            <p className="text-xs text-muted-foreground">{l}</p>
            <p data-testid={`admin-calls-total-${l.toLowerCase()}`} className="font-bold text-lg">{v}</p>
          </div>
        ))}
      </div>
      {data.calls.length === 0 && <p className="text-center text-muted-foreground py-10">No calls yet</p>}
      {data.calls.map((c) => (
        <div key={c.call_id} data-testid={`admin-call-${c.call_id}`} className="p-3 rounded-2xl bg-card border border-border text-sm">
          <button data-testid={`admin-call-toggle-${c.call_id}`} onClick={() => toggle(c.call_id)} className="w-full text-left">
            <div className="flex justify-between gap-2">
              <span className="font-semibold truncate">{c.caller_name} → {c.callee_name}</span>
              <span className="text-xs px-2 py-0.5 rounded-full bg-muted">{c.status}{c.end_reason && c.end_reason !== c.status ? ` · ${c.end_reason}` : ""}</span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">{when(c.created_at)} · {fmt(c.duration_s || 0)} · {c.coins_spent || 0} coins</p>
          </button>
          {open === c.call_id && (
            <div className="mt-2 pt-2 border-t border-border space-y-1">
              {!detail ? <p className="text-xs text-muted-foreground">Loading…</p>
                : detail.messages.length === 0 ? <p className="text-xs text-muted-foreground">No chat messages during this call</p>
                  : detail.messages.map((m) => (
                    <p key={m.message_id} className="text-xs"><b>{m.from_user === c.caller_id ? c.caller_name : c.callee_name}:</b> {m.text || `[${m.kind}]`}</p>
                  ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
};
