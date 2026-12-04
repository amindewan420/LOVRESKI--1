// Mute / camera / switch-camera / report / end buttons shown on the call window.
import { Mic, MicOff, Video, VideoOff, SwitchCamera, PhoneOff, Flag, Maximize } from "lucide-react";
import { useCall } from "@/context/CallContext";
import { useI18n } from "@/lib/i18n";

const Btn = ({ icon: Icon, onClick, label, testid, danger, active, small }) => (
  <button data-testid={testid} onClick={onClick} aria-label={label} title={label}
    className={`${small ? "w-8 h-8" : "w-11 h-11"} rounded-full flex items-center justify-center transition-colors duration-150 ${
      danger ? "bg-rose-600 hover:bg-rose-500" : active ? "bg-white text-slate-900" : "bg-white/15 hover:bg-white/25"}`}>
    <Icon className={small ? "w-4 h-4" : "w-5 h-5"} />
  </button>
);

export const CallControls = ({ compact, onExpand }) => {
  const { t } = useI18n();
  const { call, muted, camOff, toggleMute, toggleCam, switchCamera, hangup, setReportTarget } = useCall();
  if (compact) {
    return (
      <div className="absolute bottom-2 left-2 flex gap-1.5">
        <Btn small testid="call-expand" icon={Maximize} onClick={onExpand} label={t("call.expand")} />
        <Btn small danger testid="call-end-btn" icon={PhoneOff} onClick={() => hangup()} label={t("call.end")} />
      </div>
    );
  }
  return (
    <div className="absolute bottom-3 inset-x-0 flex justify-center gap-3">
      <Btn testid="call-mute-btn" icon={muted ? MicOff : Mic} active={muted} onClick={toggleMute} label={t(muted ? "call.unmute" : "call.mute")} />
      <Btn testid="call-camera-btn" icon={camOff ? VideoOff : Video} active={camOff} onClick={toggleCam} label={t(camOff ? "call.camera_on" : "call.camera_off_btn")} />
      <Btn testid="call-switch-camera-btn" icon={SwitchCamera} onClick={switchCamera} label={t("call.switch_camera")} />
      <Btn testid="call-report-btn" icon={Flag} onClick={() => setReportTarget(call.peer)} label={t("call.report")} />
      <Btn danger testid="call-end-btn" icon={PhoneOff} onClick={() => hangup()} label={t("call.end")} />
    </div>
  );
};
