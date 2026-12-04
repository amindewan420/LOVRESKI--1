import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Smartphone, History, Send } from "lucide-react";
import { adminApi } from "@/lib/adminApi";
import { pushSupported, isIOSNonStandalone, registerAndSyncToken, ADMIN_TOKEN_KEY } from "@/hooks/usePushNotifications";
import { BottomSheet } from "@/components/lovreski/BottomSheet";

const errMsg = (e) => e?.response?.data?.detail || e?.message || "Error";

export const AdminDeviceCard = ({ ready, devices, onChange }) => {
  const [on, setOn] = useState(() => !!localStorage.getItem(ADMIN_TOKEN_KEY) && typeof Notification !== "undefined" && Notification.permission === "granted");
  const [busy, setBusy] = useState(false);
  const enable = async () => {
    if (!pushSupported()) return toast.error("Browser does not support Web Push");
    if (isIOSNonStandalone()) return toast.error("On iPhone, first add this site to the home screen");
    setBusy(true);
    try {
      if ((await Notification.requestPermission()) !== "granted") throw new Error("Notification permission denied");
      await registerAndSyncToken({ admin: true });
      setOn(true); onChange?.();
      toast.success("Admin notifications enabled on this device");
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  const disable = async () => {
    const token = localStorage.getItem(ADMIN_TOKEN_KEY);
    try { if (token) await adminApi.delete("/admin/push/token", { data: { token } }); } catch { /* noop */ }
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    setOn(false); onChange?.();
    toast.success("Disabled");
  };
  const test = async () => {
    try { const { data } = await adminApi.post("/admin/push/test-self"); toast.success(`Sent to ${data.sent || 0} dev.`); }
    catch (e) { toast.error(errMsg(e)); }
  };
  return (
    <div className="p-5 rounded-2xl bg-card border border-border" data-testid="admin-device-card">
      <div className="flex items-center gap-2 mb-1"><Smartphone className="w-4 h-4 text-primary" /><h3 className="font-display font-bold">Admin notifications</h3></div>
      <p className="text-xs text-muted-foreground mb-3">New receipts, refund requests, reports, admin logins and blocks. Connected devices: <b data-testid="admin-devices-count">{devices ?? 0}</b></p>
      {!ready ? (
        <p className="text-xs p-3 rounded-xl bg-muted text-muted-foreground">First set up Firebase in the ‘Service account’ and ‘Web app config’ cards.</p>
      ) : on ? (
        <div className="grid grid-cols-2 gap-2">
          <button data-testid="admin-device-test" onClick={test} className="py-2.5 rounded-full bg-muted font-semibold text-sm">🧪 Test</button>
          <button data-testid="admin-device-disable" onClick={disable} className="py-2.5 rounded-full bg-muted font-semibold text-sm">Disable</button>
        </div>
      ) : (
        <button data-testid="admin-device-enable" disabled={busy} onClick={enable} className="w-full py-2.5 rounded-full bg-primary text-primary-foreground font-semibold text-sm disabled:opacity-60">
          {busy ? "..." : "Enable on this device"}
        </button>
      )}
    </div>
  );
};

const STATUS = { sent: "✓ delivered", sending: "⏳ sending", "no-tokens": "no devices", "not-configured": "push not set up", "pref-disabled": "disabled by user", failed: "error" };

export const PushHistoryCard = ({ refreshKey }) => {
  const [items, setItems] = useState([]);
  useEffect(() => { adminApi.get("/admin/push/history").then((r) => setItems(r.data || [])).catch(() => {}); }, [refreshKey]);
  return (
    <div className="p-5 rounded-2xl bg-card border border-border" data-testid="push-history">
      <div className="flex items-center gap-2 mb-3"><History className="w-4 h-4 text-primary" /><h3 className="font-display font-bold">Send history</h3></div>
      {items.length === 0 && <p className="text-sm text-muted-foreground">Nothing sent yet</p>}
      <div className="space-y-2 max-h-96 overflow-y-auto">
        {items.map((h) => (
          <div key={h.id} data-testid={`push-history-${h.id}`} className="p-3 rounded-xl bg-muted text-sm">
            <div className="flex justify-between gap-2">
              <p className="font-semibold truncate">{h.kind === "announcement" ? "📣" : "✉️"} {h.title}</p>
              <span className="text-[11px] text-muted-foreground shrink-0">{new Date(h.created_at).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" })}</span>
            </div>
            <p className="text-xs text-muted-foreground line-clamp-2">{h.body}</p>
            <p className="text-[11px] mt-1">
              <b>{h.target}</b> · {STATUS[h.status] || h.status} · push: {h.sent || 0} dev.{h.in_app != null ? ` · in app: ${h.in_app}` : ""}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
};

export const DirectPushSheet = ({ target, onClose }) => {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setTitle(""); setBody(""); }, [target]);
  const send = async () => {
    if (!title.trim() || !body.trim()) return toast.error("Enter both a title and text");
    setBusy(true);
    try {
      const { data } = await adminApi.post(`/admin/push/user/${target.user_id}`, { title, body });
      toast.success(data.push?.sent ? `Push delivered to ${data.push.sent} dev.` : "Saved in notifications (no push devices)");
      onClose();
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <BottomSheet open={!!target} onClose={onClose} title={`Push · ${target?.name || ""}`} testId="direct-push-sheet">
      <input data-testid="direct-push-title" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} placeholder="Title" className="w-full px-3 py-2.5 rounded-xl bg-muted border border-border text-sm mb-2" />
      <textarea data-testid="direct-push-body" value={body} maxLength={300} rows={4} onChange={(e) => setBody(e.target.value)} placeholder="Message text" className="w-full px-3 py-2.5 rounded-xl bg-muted border border-border text-sm" />
      <button data-testid="direct-push-send" disabled={busy} onClick={send} className="mt-3 w-full py-3 rounded-full bg-primary text-primary-foreground font-semibold flex items-center justify-center gap-2 disabled:opacity-60">
        <Send className="w-4 h-4" /> {busy ? "..." : "Send"}
      </button>
    </BottomSheet>
  );
};
