// Global video-call state: signaling over the app WebSocket, WebRTC peer, billing + end-of-call handling.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { createChatSocket } from "@/lib/ws";
import { createPeer, getCallMedia, VIDEO_CONSTRAINTS } from "@/lib/rtc";
import { playSound } from "@/lib/sound";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/lib/i18n";

const CallCtx = createContext(null);
export const useCall = () => useContext(CallCtx);
const RECONNECT_LIMIT_MS = 20000;

export function CallProvider({ children }) {
  const { user, refresh } = useAuth();
  const { tEn: tLive } = useI18n();
  const tRef = useRef(tLive);
  tRef.current = tLive;
  const t = useCallback((k) => tRef.current(k), []);
  const nav = useNavigate();
  const [call, setCall] = useState(null);         // { call_id, role, peer, status, startedAt, remoteVideo }
  const [preflight, setPreflight] = useState(null); // peer awaiting permission confirmation
  const [notice, setNotice] = useState(null);       // { kind: "insufficient" | "ended_coins" }
  const [layout, setLayout] = useState("docked");   // docked | pip | full
  const [localStream, setLocalStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const [muted, setMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);
  const [facing, setFacing] = useState("user");
  const [privacy, setPrivacy] = useState({ hide_video: false });
  const [reportTarget, setReportTarget] = useState(null);

  const sock = useRef(null);
  const peer = useRef(null);
  const callRef = useRef(null);
  const streamRef = useRef(null);
  const queued = useRef([]);
  const ice = useRef(null);
  const reconnectTimer = useRef(null);
  const ringTimer = useRef(null);

  const patchCall = (p) => setCall((c) => { const n = c ? { ...c, ...p } : c; callRef.current = n; return n; });
  const sendSignal = (signal) => sock.current?.send({ type: "call_signal", call_id: callRef.current?.call_id, signal });

  const cleanup = useCallback(() => {
    clearTimeout(reconnectTimer.current);
    clearInterval(ringTimer.current);
    peer.current?.close(); peer.current = null;
    streamRef.current?.getTracks().forEach((tr) => tr.stop()); streamRef.current = null;
    queued.current = [];
    callRef.current = null;
    setCall(null); setLocalStream(null); setRemoteStream(null);
    setMuted(false); setCamOff(false); setFacing("user"); setLayout("docked");
  }, []);

  const refreshPrivacy = useCallback(async () => {
    try { const { data } = await api.get("/calls/privacy"); setPrivacy(data); return data; } catch { return privacy; }
  }, [privacy]);

  const openMedia = async (wantVideo) => {
    const stream = await getCallMedia({ video: wantVideo });
    streamRef.current = stream;
    setLocalStream(stream);
    return stream;
  };

  const startPeer = (polite) => {
    peer.current = createPeer({
      iceServers: ice.current, stream: streamRef.current, polite, sendSignal,
      onRemoteStream: (s) => setRemoteStream(new MediaStream(s.getTracks())),
      onStateChange: (state) => {
        if (state === "connected") {
          clearTimeout(reconnectTimer.current); reconnectTimer.current = null;
          patchCall({ status: "active", startedAt: callRef.current?.startedAt || Date.now() });
        } else if (state === "disconnected" || state === "failed") {
          patchCall({ status: "reconnecting" });
          if (!polite) peer.current?.restart().catch(() => {});
          if (!reconnectTimer.current) reconnectTimer.current = setTimeout(() => hangup("network"), RECONNECT_LIMIT_MS);
        }
      },
    });
    sendSignal({ type: "cam", on: !camOffRef() });
    const backlog = queued.current; queued.current = [];
    backlog.forEach((s) => onSignal(s));
  };
  const camOffRef = () => !streamRef.current?.getVideoTracks().some((tr) => tr.enabled);

  const onSignal = (sig) => {
    if (sig?.type === "cam") return patchCall({ remoteVideo: !!sig.on });
    if (!peer.current) { queued.current.push(sig); return; }
    peer.current.handleSignal(sig).catch(() => {});
  };

  // ── Caller ──
  const requestCall = useCallback((peerUser) => {
    if (callRef.current) return toast.error(t("call.already_in_call"));
    setPreflight(peerUser);
  }, [t]);

  const confirmCall = async () => {
    const peerUser = preflight;
    setPreflight(null);
    if ((user?.coins ?? 0) < 2) return setNotice({ kind: "insufficient" });  // server re-checks
    const pv = await refreshPrivacy();
    try {
      await openMedia(!pv.hide_video);
    } catch {
      return toast.error(t("call.permission_denied"));
    }
    if (pv.hide_video) setCamOff(true);
    let started;
    try {
      ({ data: started } = await api.post("/calls/start", { callee_id: peerUser.user_id }));
    } catch (e) {
      cleanup();
      const d = e.response?.data?.detail;
      if (e.response?.status === 402) return setNotice({ kind: "insufficient" });
      if (d?.code === "call_not_allowed") return toast.error(t("call.not_available"));
      if (d?.code === "busy") return toast.error(t("call.busy"));
      return toast.error(t("call.failed"));
    }
    ice.current = started.iceServers;
    const c = { call_id: started.call.call_id, role: "caller", peer: started.callee || peerUser, status: "ringing", remoteVideo: true };
    callRef.current = c; setCall(c);
  };

  // ── Callee ──
  const acceptCall = async () => {
    const c = callRef.current;
    if (!c) return;
    clearInterval(ringTimer.current);
    const pv = await refreshPrivacy();
    try {
      await openMedia(!pv.hide_video);
    } catch {
      toast.error(t("call.permission_denied"));
      return declineCall();
    }
    if (pv.hide_video) setCamOff(true);
    try {
      const { data } = await api.post(`/calls/${c.call_id}/accept`);
      ice.current = data.iceServers;
      patchCall({ status: "connecting", startedAt: Date.now() });
      nav(`/chats/${c.peer.user_id}`);
      startPeer(true);
    } catch (e) {
      toast.error(e.response?.data?.detail?.message || t("call.failed"));
      cleanup();
    }
  };

  const declineCall = async () => {
    const c = callRef.current;
    if (c) api.post(`/calls/${c.call_id}/decline`).catch(() => {});
    cleanup();
  };

  const hangup = useCallback(async (reason = "hangup") => {
    const c = callRef.current;
    if (!c) return;
    cleanup();
    let duration = 0;
    try { ({ data: { call: { duration_s: duration = 0 } = {} } } = await api.post(`/calls/${c.call_id}/end`, { reason })); } catch { /* already ended */ }
    if (reason === "network") toast.error(t("call.ended_network"));
    else if (c.status !== "ringing" && c.status !== "incoming") {
      toast(t("call.ended").replace("{time}", fmtDuration(duration)), { action: { label: t("call.report"), onClick: () => setReportTarget(c.peer) } });
    }
    refresh();
  }, [cleanup, t, refresh]);

  // ── Controls ──
  const toggleMute = () => {
    const next = !muted;
    streamRef.current?.getAudioTracks().forEach((tr) => { tr.enabled = !next; });
    setMuted(next);
  };
  const toggleCam = () => {
    if (privacy.hide_video) return toast(t("call.video_hidden_setting"));
    const tracks = streamRef.current?.getVideoTracks() || [];
    if (!tracks.length) return;
    const next = !camOff;
    tracks.forEach((tr) => { tr.enabled = !next; });
    setCamOff(next);
    sendSignal({ type: "cam", on: !next });
  };
  const switchCamera = async () => {
    const old = streamRef.current?.getVideoTracks()[0];
    if (!old || camOff) return;
    const nextFacing = facing === "user" ? "environment" : "user";
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ video: VIDEO_CONSTRAINTS(nextFacing) });
      const track = fresh.getVideoTracks()[0];
      await peer.current?.replaceVideoTrack(track);
      streamRef.current.removeTrack(old); old.stop();
      streamRef.current.addTrack(track);
      setLocalStream(new MediaStream(streamRef.current.getTracks()));
      setFacing(nextFacing);
    } catch { toast.error(t("call.switch_failed")); }
  };

  // ── Signaling socket ──
  useEffect(() => {
    if (!user?.user_id) return;
    const onEvent = (ev) => {
      const d = ev.data || {};
      if (ev.type === "call_incoming") {
        if (callRef.current) return api.post(`/calls/${d.call_id}/decline`).catch(() => {});
        const c = { call_id: d.call_id, role: "callee", peer: d.from, status: "incoming", remoteVideo: d.caller_video !== false };
        callRef.current = c; setCall(c);
        playSound("incoming");
        ringTimer.current = setInterval(() => playSound("incoming"), 2500);
      } else if (d.call_id !== callRef.current?.call_id) {
        return;
      } else if (ev.type === "call_accepted") {
        patchCall({ status: "connecting", startedAt: Date.now(), remoteVideo: d.callee_video !== false });
        startPeer(false);
        peer.current.offer().catch(() => {});
      } else if (ev.type === "call_signal") {
        onSignal(d.signal);
      } else if (ev.type === "call_billed") {
        patchCall({ coins: d.coins });
      } else if (ev.type === "call_ended") {
        const role = callRef.current?.role;
        const peerUser = callRef.current?.peer;
        cleanup();
        const report = peerUser && { action: { label: t("call.report"), onClick: () => setReportTarget(peerUser) } };
        if (d.reason === "insufficient_coins" && role === "caller") setNotice({ kind: "ended_coins" });
        else if (d.status === "declined" && role === "caller") toast(t("call.declined"));
        else if (d.status === "missed") toast(t(role === "caller" ? "call.no_answer" : "call.missed"));
        else if (d.status === "ended" || d.reason === "insufficient_coins") toast(t("call.ended").replace("{time}", fmtDuration(d.duration_s)), report);
        refresh();
      }
    };
    // After a WS drop (e.g. server restart) make sure our call still exists server-side.
    const onOpen = () => {
      const c = callRef.current;
      if (!c || c.status === "incoming") return;
      api.get("/calls/active").then(({ data }) => {
        if (callRef.current?.call_id === c.call_id && data.call?.call_id !== c.call_id) {
          cleanup(); toast.error(t("call.ended_network")); refresh();
        }
      }).catch(() => {});
    };
    sock.current = createChatSocket({ onEvent, onOpen });
    // A reload drops the peer connection — close any call we were still part of.
    api.get("/calls/active").then(({ data }) => {
      if (data.call && !callRef.current) api.post(`/calls/${data.call.call_id}/end`, { reason: "network" }).catch(() => {});
    }).catch(() => {});
    refreshPrivacy();
    return () => { sock.current?.close(); sock.current = null; };
  }, [user?.user_id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => cleanup(), [cleanup]);

  const value = {
    call, preflight, notice, layout, expand: () => { setLayout("docked"); if (callRef.current) nav(`/chats/${callRef.current.peer.user_id}`); }, reportTarget, setReportTarget, localStream, remoteStream, muted, camOff, privacy,
    setLayout, setPreflight, setNotice, requestCall, confirmCall, acceptCall, declineCall, hangup,
    toggleMute, toggleCam, switchCamera, refreshPrivacy,
  };
  return <CallCtx.Provider value={value}>{children}</CallCtx.Provider>;
}

export const fmtDuration = (s = 0) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
