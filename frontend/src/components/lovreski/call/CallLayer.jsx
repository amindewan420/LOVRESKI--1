// Dialogs around a call: permission/cost preflight, incoming ring, coin notices, report.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Video, Phone, PhoneOff, Coins, ShieldAlert } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { useCall } from "@/context/CallContext";
import { useI18n } from "@/lib/i18n";
import { CallWindow } from "./CallWindow";

const Avatar = ({ u, size = "w-20 h-20" }) => (
  u?.photo ? <img src={u.photo} alt="" className={`${size} rounded-full object-cover mx-auto`} /> : <div className={`${size} rounded-full bg-muted mx-auto`} />
);

const Preflight = () => {
  const { t, tEn } = useI18n();
  const { preflight, setPreflight, confirmCall, privacy } = useCall();
  return (
    <Dialog open={!!preflight} onOpenChange={(o) => !o && setPreflight(null)}>
      <DialogContent data-testid="call-preflight" className="max-w-sm rounded-3xl text-center">
        <Avatar u={preflight} />
        <DialogTitle className="font-display text-xl no-translate">{preflight?.name}</DialogTitle>
        <DialogDescription>{t(privacy.hide_video ? "call.permission_mic" : "call.permission_text")}</DialogDescription>
        <p data-testid="call-preflight-cost" className="text-sm flex items-center justify-center gap-1.5 font-semibold">
          <Coins className="w-4 h-4 text-amber-500" /> {t("call.cost_note")}
        </p>
        <button data-testid="call-preflight-start" onClick={confirmCall} className="btn-pill bg-primary text-primary-foreground w-full flex items-center justify-center gap-2">
          <Video className="w-4 h-4" /> {t("call.allow_and_call")}
        </button>
        <button data-testid="call-preflight-cancel" onClick={() => setPreflight(null)} className="text-sm text-muted-foreground">{t("call.cancel")}</button>
      </DialogContent>
    </Dialog>
  );
};

const Incoming = () => {
  const { t, tEn } = useI18n();
  const { call, acceptCall, declineCall } = useCall();
  if (call?.status !== "incoming") return null;
  return (
    <div data-testid="call-incoming" className="fixed inset-x-3 top-3 z-[70] max-w-md mx-auto rounded-3xl bg-slate-900 text-white p-4 shadow-2xl flex items-center gap-3 animate-in slide-in-from-top">
      <Avatar u={call.peer} size="w-12 h-12" />
      <div className="flex-1 min-w-0">
        <p className="font-semibold truncate no-translate">{call.peer?.name}</p>
        <p className="text-xs text-white/70">{t("call.incoming")}</p>
        <p className="text-[11px] text-white/50">{t("call.permission_on_accept")}</p>
      </div>
      <button data-testid="call-decline-btn" onClick={declineCall} aria-label={t("call.decline")} className="w-11 h-11 rounded-full bg-rose-600 flex items-center justify-center"><PhoneOff className="w-5 h-5" /></button>
      <button data-testid="call-accept-btn" onClick={acceptCall} aria-label={t("call.accept")} className="w-11 h-11 rounded-full bg-emerald-500 flex items-center justify-center animate-pulse"><Phone className="w-5 h-5" /></button>
    </div>
  );
};

const CoinNotice = () => {
  const { t, tEn } = useI18n();
  const nav = useNavigate();
  const { notice, setNotice } = useCall();
  const ended = notice?.kind === "ended_coins";
  return (
    <Dialog open={!!notice} onOpenChange={(o) => !o && setNotice(null)}>
      <DialogContent data-testid="call-coins-dialog" className="max-w-sm rounded-3xl text-center">
        <Coins className="w-10 h-10 text-amber-500 mx-auto" />
        <DialogTitle className="font-display text-xl">{t(ended ? "call.ended_coins" : "call.insufficient_title")}</DialogTitle>
        <DialogDescription data-testid="call-coins-message">{t("call.insufficient")}</DialogDescription>
        <button data-testid="call-buy-coins" onClick={() => { setNotice(null); nav("/premium"); }} className="btn-pill bg-primary text-primary-foreground w-full">{t("call.buy_coins")}</button>
      </DialogContent>
    </Dialog>
  );
};

const REASONS = ["inappropriate", "harassment", "fake", "other"];
const Report = () => {
  const { t, tEn } = useI18n();
  const { reportTarget, setReportTarget } = useCall();
  const [busy, setBusy] = useState(false);
  const send = async (r) => {
    setBusy(true);
    try {
      await api.post("/report", { target_user_id: reportTarget.user_id, reason: `video_call: ${r}` });
      toast.success(tEn("call.report_sent")); setReportTarget(null);
    } catch { toast.error(tEn("call.failed")); } finally { setBusy(false); }
  };
  return (
    <Dialog open={!!reportTarget} onOpenChange={(o) => !o && setReportTarget(null)}>
      <DialogContent data-testid="call-report-dialog" className="max-w-sm rounded-3xl z-[80]">
        <ShieldAlert className="w-8 h-8 text-rose-500" />
        <DialogTitle className="font-display text-lg">{t("call.report_title")}</DialogTitle>
        <div className="space-y-2">
          {REASONS.map((r) => (
            <button key={r} disabled={busy} data-testid={`call-report-${r}`} onClick={() => send(r)}
              className="w-full text-left px-4 py-3 rounded-2xl bg-muted hover:bg-muted/70 text-sm font-medium">{t(`call.reason.${r}`)}</button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
};

export const CallLayer = () => (
  <>
    <Preflight />
    <Incoming />
    <CallWindow />
    <CoinNotice />
    <Report />
  </>
);
