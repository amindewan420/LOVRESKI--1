// Settings → Video Call Privacy: hide my video globally + who may video call me.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { VideoOff } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useCall } from "@/context/CallContext";
import { Tx } from "@/lib/contentTranslate";

const WHO = ["matches", "everyone", "one", "nobody"];

export const CallPrivacySettings = () => {
  const { t, tEn } = useI18n();
  const { refreshPrivacy } = useCall();
  const [p, setP] = useState(null);
  const [people, setPeople] = useState([]);

  useEffect(() => {
    api.get("/calls/privacy").then(({ data }) => setP(data)).catch(() => {});
    api.get("/chats").then(({ data }) => setPeople((data || []).map((c) => c.user).filter(Boolean))).catch(() => {});
  }, []);

  const save = async (patch) => {
    try {
      const { data } = await api.patch("/calls/privacy", patch);
      setP(data); refreshPrivacy();
    } catch (e) { toast.error(e.response?.data?.detail || tEn("call.failed")); }
  };
  if (!p) return null;

  return (
    <div data-testid="call-privacy-settings">
      <div className="flex justify-between items-center gap-3 px-4 py-3 text-sm">
        <span className="flex items-center gap-2"><VideoOff className="w-4 h-4" /> {t("callp.hide_video")}</span>
        <Switch data-testid="call-hide-video-toggle" checked={p.hide_video} onCheckedChange={(v) => save({ hide_video: v })} />
      </div>
      <div className="px-4 py-3 text-sm">
        <p className="font-semibold mb-2">{t("callp.who")}</p>
        <div className="space-y-1.5">
          {WHO.map((w) => (
            <label key={w} className="flex items-start gap-2 cursor-pointer py-1">
              <input type="radio" name="call-who" data-testid={`call-who-${w}`} className="mt-1 accent-primary" checked={p.who === w}
                onChange={() => (w === "one" && !p.allowed_user_id ? setP({ ...p, who: "one" }) : save({ who: w }))} />
              <span>
                <span className="block">{t(`callp.who.${w}`)}</span>
                <span className="block text-xs text-muted-foreground">{t(`callp.who.${w}.hint`)}</span>
              </span>
            </label>
          ))}
        </div>
        {p.who === "one" && (
          <div className="mt-2">
            <Select value={p.allowed_user_id || undefined} onValueChange={(v) => save({ who: "one", allowed_user_id: v })}>
              <SelectTrigger data-testid="call-allowed-person" className="rounded-xl no-translate">
                <SelectValue placeholder={t("callp.pick_person")} />
              </SelectTrigger>
              <SelectContent>
                {people.map((u) => <SelectItem key={u.user_id} value={u.user_id} data-testid={`call-allowed-${u.user_id}`} className="no-translate"><Tx text={u.name} mode="name" /></SelectItem>)}
              </SelectContent>
            </Select>
            {!p.allowed_user_id && <p data-testid="call-allowed-hint" className="text-xs text-rose-600 mt-1">{t("callp.pick_hint")}</p>}
          </div>
        )}
      </div>
    </div>
  );
};
