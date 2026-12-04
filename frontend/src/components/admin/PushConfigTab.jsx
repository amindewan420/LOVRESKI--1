import { useEffect, useRef, useState } from "react";
import { adminApi as api } from "@/lib/adminApi";
import { toast } from "sonner";
import { AdminDeviceCard, PushHistoryCard } from "@/components/admin/AdminPushExtras";
import { BellRing, Upload, CheckCircle2, AlertCircle, Trash2, Send, KeyRound } from "lucide-react";

const FIELDS = [
  { k: "project_id", ex: "lovreski-12345", label: "Project ID", ph: "Firebase Console → ⚙ Project settings → General → Project ID (auto-filled from JSON)" },
  { k: "api_key", ex: "AIzaSy…", label: "Web API Key", ph: "Project settings → General → Your apps → Web app → SDK setup → apiKey" },
  { k: "app_id", ex: "1:1234567890:web:abc123…", label: "App ID", ph: "Project settings → General → Your apps → Web app → appId (1:123…:web:abc…)" },
  { k: "sender_id", ex: "1234567890", label: "Sender ID", ph: "Project settings → Cloud Messaging → Sender ID (messagingSenderId)" },
  { k: "vapid_key", ex: "BKx…(long key)", label: "VAPID key (Web Push certificate)", ph: "Project settings → Cloud Messaging → Web configuration → Web Push certificates → Key pair" },
  { k: "auth_domain", ex: "lovreski-12345.firebaseapp.com", label: "Auth domain (optional)", ph: "<project-id>.firebaseapp.com — auto-filled by default" },
];

const errMsg = (e) => e?.response?.data?.detail || e.message || "Error";

const StatusPill = ({ ok, children, testid }) => (
  <span data-testid={testid} className={`inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full ${ok ? "bg-emerald-500/15 text-emerald-600" : "bg-amber-500/15 text-amber-600"}`}>
    {ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}{children}
  </span>
);

const ServiceAccountCard = ({ cfg, onSaved }) => {
  const fileRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const onFile = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    setBusy(true);
    try {
      const text = await f.text();
      const { data } = await api.put("/admin/push/config", { service_account_json: text });
      onSaved(data);
      toast.success("Service account uploaded and verified");
    } catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!window.confirm("Delete service account? Push notifications will stop working.")) return;
    try {
      const { data } = await api.delete("/admin/push/service-account");
      onSaved(data);
      toast.success("Service account deleted");
    } catch (err) { toast.error(errMsg(err)); }
  };
  return (
    <div className="p-5 rounded-2xl bg-card border border-border">
      <div className="flex items-center gap-2 mb-1"><KeyRound className="w-4 h-4 text-primary" /><h3 className="font-display font-bold">Service account (.json)</h3></div>
      <p className="text-xs text-muted-foreground mb-3">Firebase Console → ⚙ Project settings → <b>Service accounts</b> → «Generate new private key». File is encrypted in the database and is never sent to the browser.</p>
      {cfg.has_service_account ? (
        <div data-testid="push-sa-info" className="p-3 rounded-xl bg-muted text-sm flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-semibold truncate">{cfg.client_email}</p>
            <p className="text-xs text-muted-foreground">project: {cfg.sa_project_id}</p>
          </div>
          <button data-testid="push-sa-remove" onClick={remove} className="p-2 rounded-full hover:bg-background text-rose-500"><Trash2 className="w-4 h-4" /></button>
        </div>
      ) : (
        <p data-testid="push-sa-empty" className="text-sm text-muted-foreground p-3 rounded-xl bg-muted">File not uploaded yet</p>
      )}
      <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={onFile} data-testid="push-sa-file" />
      <button data-testid="push-sa-upload" disabled={busy} onClick={() => fileRef.current?.click()} className="mt-3 w-full py-2.5 rounded-full bg-primary text-primary-foreground font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60">
        <Upload className="w-4 h-4" /> {busy ? "Checking..." : cfg.has_service_account ? "Replace file" : "Upload JSON file"}
      </button>
    </div>
  );
};

const WebConfigCard = ({ cfg, onSaved }) => {
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { setForm(Object.fromEntries(FIELDS.map((f) => [f.k, cfg[f.k] || ""]))); }, [cfg]);
  const save = async () => {
    setBusy(true);
    try { const { data } = await api.put("/admin/push/config", form); onSaved(data); toast.success("Settings saved"); }
    catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
  };
  return (
    <div className="p-5 rounded-2xl bg-card border border-border">
      <h3 className="font-display font-bold mb-1">Web app config & VAPID</h3>
      <p className="text-xs text-muted-foreground mb-4">If this project has no web app yet: Project settings → General → «Add app» → Web (&lt;/&gt;).</p>
      <div className="space-y-3">
        {FIELDS.map((f) => (
          <label key={f.k} className="block">
            <span className="text-xs font-semibold text-muted-foreground">{f.label}</span>
            <input data-testid={`push-field-${f.k}`} value={form[f.k] || ""} placeholder={f.ex} title={f.ph} onChange={(e) => setForm({ ...form, [f.k]: e.target.value })}
              className="mt-1 w-full px-3 py-2 rounded-xl bg-muted border border-border text-sm placeholder:text-[11px] placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-primary/40" />
            <span data-testid={`push-hint-${f.k}`} className="block mt-1 text-[11px] leading-snug text-muted-foreground">{f.ph}</span>
          </label>
        ))}
      </div>
      <button data-testid="push-config-save" disabled={busy} onClick={save} className="mt-4 w-full py-2.5 rounded-full bg-foreground text-background font-semibold text-sm disabled:opacity-60">{busy ? "..." : "Save"}</button>
    </div>
  );
};

const AnnounceCard = ({ ready, onSent }) => {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!title.trim() || !body.trim()) return toast.error("Enter both a title and text");
    if (!window.confirm("Send this announcement to all users?")) return;
    setBusy(true);
    try {
      const { data } = await api.post("/admin/push/announce", { title, body, url: "/home" });
      toast.success(`Sent: in app ${data.in_app}, push queued for ${data.queued_devices} devices`);
      setTimeout(() => onSent?.(), 2500);
      setTitle(""); setBody(""); onSent?.();
    } catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
  };
  return (
    <div className="p-5 rounded-2xl bg-card border border-border">
      <h3 className="font-display font-bold mb-1">Announcement for all</h3>
      <p className="text-xs text-muted-foreground mb-3">Will appear in app notifications{ready ? " and as a push for those who enabled them" : " (push won’t send until Firebase is set up)"}.</p>
      <input data-testid="announce-title" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} placeholder="Title" className="w-full px-3 py-2 rounded-xl bg-muted border border-border text-sm mb-2" />
      <textarea data-testid="announce-body" value={body} maxLength={300} onChange={(e) => setBody(e.target.value)} placeholder="Announcement text" rows={3} className="w-full px-3 py-2 rounded-xl bg-muted border border-border text-sm" />
      <button data-testid="announce-send" disabled={busy} onClick={send} className="mt-3 w-full py-2.5 rounded-full bg-primary text-primary-foreground font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60"><Send className="w-4 h-4" /> {busy ? "..." : "Send"}</button>
    </div>
  );
};

export const PushConfigTab = () => {
  const [cfg, setCfg] = useState(null);
  const [histKey, setHistKey] = useState(0);
  const load = () => api.get("/admin/push/config").then((r) => setCfg(r.data)).catch(() => toast.error("Failed to load settings"));
  useEffect(() => { load(); }, []);
  if (!cfg) return <p className="text-muted-foreground text-sm">Loading...</p>;
  const onSaved = (data) => setCfg((c) => ({ ...c, ...data }));
  return (
    <div data-testid="admin-push-tab" className="grid lg:grid-cols-2 gap-6 items-start">
      <div className="lg:col-span-2 p-4 sm:p-5 rounded-2xl bg-card border border-border flex flex-wrap items-center gap-3">
        <BellRing className="w-5 h-5 text-primary" />
        <h3 className="font-display font-bold mr-auto">Push-notifications (Firebase Cloud Messaging)</h3>
        <StatusPill ok={cfg.ready} testid="push-status-pill">{cfg.ready ? "Active" : "Not set up"}</StatusPill>
        <span data-testid="push-devices" className="text-xs text-muted-foreground">{cfg.subscribed_users ?? 0} users · {cfg.devices ?? 0} devices</span>
      </div>
      <div className="space-y-6">
        <AdminDeviceCard ready={cfg.ready} devices={cfg.admin_devices} onChange={load} />
        <AnnounceCard ready={cfg.ready} onSent={() => setHistKey((k) => k + 1)} />
        <PushHistoryCard refreshKey={histKey} />
      </div>
      <div className="space-y-6">
        <ServiceAccountCard cfg={cfg} onSaved={onSaved} />
        <WebConfigCard cfg={cfg} onSaved={onSaved} />
      </div>
    </div>
  );
};
