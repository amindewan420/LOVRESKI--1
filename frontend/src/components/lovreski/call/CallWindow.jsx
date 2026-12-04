// Floating / docked / full-screen video window with drag, corner-resize and zoom-crop.
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { Maximize2, Minimize2, PictureInPicture2, ZoomIn, ZoomOut, Crop, Coins } from "lucide-react";
import { useCall, fmtDuration } from "@/context/CallContext";
import { useI18n } from "@/lib/i18n";
import { CallControls } from "./CallControls";

const DOCK_VH = 45;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const Video = ({ stream, muted, mirrored, className, style }) => {
  const ref = useRef(null);
  useEffect(() => { if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream || null; }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} className={className} style={{ ...(mirrored ? { transform: "scaleX(-1)" } : {}), ...style }} />;
};

const useTicker = (startedAt) => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  return startedAt ? Math.floor((now - startedAt) / 1000) : 0;
};

export const CallWindow = () => {
  const { t } = useI18n();
  const loc = useLocation();
  const { call, layout, setLayout, localStream, remoteStream, camOff } = useCall();
  const [box, setBox] = useState(() => ({ w: 170, h: 240, x: window.innerWidth - 186, y: 80 }));
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [fill, setFill] = useState(true);
  const drag = useRef(null);
  const elapsed = useTicker(call?.status === "active" || call?.status === "reconnecting" ? call.startedAt : null);

  // Docked only makes sense on that person's chat; elsewhere fall back to the floating window.
  const onPeerChat = loc.pathname === `/chats/${call?.peer?.user_id}`;
  const mode = layout === "docked" && !onPeerChat ? "pip" : layout;

  const onPointerDown = (e, kind) => {
    if (e.target.closest("button")) return;
    e.preventDefault();
    drag.current = { kind, sx: e.clientX, sy: e.clientY, box: { ...box }, pan: { ...pan } };
    const move = (ev) => {
      const d = drag.current; if (!d) return;
      const dx = ev.clientX - d.sx, dy = ev.clientY - d.sy;
      if (d.kind === "move") setBox((b) => ({ ...b, x: clamp(d.box.x + dx, 0, window.innerWidth - b.w), y: clamp(d.box.y + dy, 0, window.innerHeight - b.h) }));
      else if (d.kind === "resize") setBox((b) => ({ ...b, w: clamp(d.box.w + dx, 120, window.innerWidth - b.x), h: clamp(d.box.h + dy, 160, window.innerHeight - b.y) }));
      else if (d.kind === "pan") setPan({ x: d.pan.x + dx / zoom, y: d.pan.y + dy / zoom });
    };
    const up = () => { drag.current = null; window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const setZoomClamped = (z) => { const nz = clamp(z, 1, 3); setZoom(nz); if (nz === 1) setPan({ x: 0, y: 0 }); };

  if (!call || call.status === "incoming") return null;

  const frame = mode === "full" ? { inset: 0 }
    : mode === "docked" ? { top: 0, left: "50%", transform: "translateX(-50%)", width: "100%", maxWidth: 448, height: `${DOCK_VH}dvh` }
      : { left: box.x, top: box.y, width: box.w, height: box.h };
  const compact = mode === "pip";
  const showRemote = call.remoteVideo && remoteStream?.getVideoTracks().length > 0;
  const statusText = { ringing: t("call.calling"), connecting: t("call.connecting"), reconnecting: t("call.reconnecting") }[call.status];

  return (
    <div data-testid="call-window" data-layout={mode}
      className={`fixed z-[60] bg-slate-950 text-white overflow-hidden shadow-2xl ${compact ? "rounded-2xl ring-1 ring-white/20 touch-none" : ""}`}
      style={frame} onPointerDown={compact ? (e) => onPointerDown(e, "move") : undefined}>
      {/* Remote video (zoom + pan = crop) */}
      <div className="absolute inset-0" onPointerDown={!compact && zoom > 1 ? (e) => onPointerDown(e, "pan") : undefined}
        onWheel={(e) => !compact && setZoomClamped(zoom - e.deltaY * 0.002)}>
        {showRemote ? (
          <Video stream={remoteStream} className={`w-full h-full ${fill ? "object-cover" : "object-contain"}`}
            style={{ transform: `scale(${zoom}) translate(${pan.x}px, ${pan.y}px)`, transition: drag.current ? "none" : "transform 120ms" }} />
        ) : (
          <div data-testid="call-remote-placeholder" className="w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-b from-slate-800 to-slate-950">
            {call.peer?.photo
              ? <img src={call.peer.photo} alt="" className={`${compact ? "w-14 h-14" : "w-24 h-24"} rounded-full object-cover ring-4 ring-white/10`} />
              : <div className={`${compact ? "w-14 h-14" : "w-24 h-24"} rounded-full bg-slate-700`} />}
            {!compact && call.status === "active" && <p className="text-xs text-white/70">{t("call.camera_off")}</p>}
          </div>
        )}
        {/* keep remote audio playing even when the peer's camera is off */}
        {!showRemote && remoteStream && <Video stream={remoteStream} className="hidden" />}
      </div>

      {/* Local preview */}
      {localStream && !camOff && localStream.getVideoTracks().length > 0 && (
        <Video stream={localStream} muted mirrored
          className={`absolute object-cover rounded-xl ring-2 ring-white/30 ${compact ? "w-12 h-16 bottom-2 right-2" : "w-24 h-32 right-3 bottom-20"}`} />
      )}

      {/* Top bar */}
      <div className="absolute top-0 inset-x-0 p-2 flex items-center gap-2 bg-gradient-to-b from-black/60 to-transparent">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold truncate no-translate">{call.peer?.name}</p>
          <p data-testid="call-status" className="text-[11px] text-white/80">{statusText || fmtDuration(elapsed)}</p>
        </div>
        {!compact && (
          <span data-testid="call-cost" className="text-[11px] flex items-center gap-1 bg-white/10 rounded-full px-2 py-0.5">
            <Coins className="w-3 h-3" /> {t("call.cost_per_min")}{call.coins != null && ` · ${call.coins}`}
          </span>
        )}
        {!compact && <>
          <IconBtn testid="call-zoom-out" onClick={() => setZoomClamped(zoom - 0.25)} icon={ZoomOut} label={t("call.zoom_out")} />
          <IconBtn testid="call-zoom-in" onClick={() => setZoomClamped(zoom + 0.25)} icon={ZoomIn} label={t("call.zoom_in")} />
          <IconBtn testid="call-crop" onClick={() => setFill((f) => !f)} icon={Crop} label={t("call.crop")} />
        </>}
        {mode !== "pip" && <IconBtn testid="call-pip" onClick={() => setLayout("pip")} icon={PictureInPicture2} label={t("call.pip")} />}
        <IconBtn testid="call-fullscreen" onClick={() => setLayout(mode === "full" ? "docked" : "full")}
          icon={mode === "full" ? Minimize2 : Maximize2} label={t(mode === "full" ? "call.minimize" : "call.fullscreen")} />
      </div>

      <CallControls compact={compact} onExpand={() => setLayout("docked")} />

      {compact && (
        <div data-testid="call-resize-handle" onPointerDown={(e) => { e.stopPropagation(); onPointerDown(e, "resize"); }}
          className="absolute bottom-0 right-0 w-5 h-5 cursor-se-resize touch-none"
          style={{ background: "linear-gradient(135deg, transparent 50%, rgba(255,255,255,.6) 50%)" }} />
      )}
    </div>
  );
};

const IconBtn = ({ icon: Icon, onClick, label, testid }) => (
  <button data-testid={testid} onClick={onClick} aria-label={label} title={label}
    className="p-1.5 rounded-full bg-white/10 hover:bg-white/25 transition-colors">
    <Icon className="w-4 h-4" />
  </button>
);

export const CALL_DOCK_VH = DOCK_VH;
