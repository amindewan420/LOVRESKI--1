// Live distance for the chat header: shares my position while the chat is visible and polls the peer's distance.
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";

const POLL_MS = 10000;

export const formatDistance = (km, t) => {
  if (km == null) return null;
  if (km < 1) return `${Math.max(1, Math.round(km * 1000))} ${t("unit.m")}`;
  const v = Math.round(km * 10) / 10;
  return `${Number.isInteger(v) ? v : v.toFixed(1)} ${t("unit.km")}`;
};

// Returns { km, reason } where reason is "ok" | "self_off" | "other_off" | null (loading).
export function useLiveDistance(otherId) {
  const [state, setState] = useState({ km: null, reason: null });
  const lastSent = useRef(0);

  useEffect(() => {
    if (!otherId) return;
    let watchId = null;
    let timer = null;
    let alive = true;

    const poll = async () => {
      try {
        const { data } = await api.get(`/chat/distance/${otherId}`);
        if (!alive) return;
        const km = data.distance_km == null ? null : Math.round(data.distance_km * 1000) / 1000;
        // Skip re-render when nothing changed
        setState((s) => (s.km === km && s.reason === data.reason ? s : { km, reason: data.reason }));
      } catch { /* keep last value */ }
    };

    const startGeo = () => {
      if (!navigator.geolocation || watchId != null) return;
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          if (Date.now() - lastSent.current < POLL_MS) return;
          lastSent.current = Date.now();
          api.put("/profile/location", { lat: pos.coords.latitude, lng: pos.coords.longitude }).then(poll).catch(() => {});
        },
        (err) => { if (err.code === err.PERMISSION_DENIED) api.post("/profile/location/off").then(poll).catch(() => {}); },
        { enableHighAccuracy: false, maximumAge: POLL_MS, timeout: 15000 },
      );
    };
    const stop = () => {
      clearInterval(timer); timer = null;
      if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
    };
    const start = () => {
      if (timer) return;
      startGeo();
      poll();
      timer = setInterval(poll, POLL_MS);
    };
    const onVisibility = () => (document.visibilityState === "visible" ? start() : stop());

    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => { alive = false; stop(); document.removeEventListener("visibilitychange", onVisibility); };
  }, [otherId]);

  return state;
}
