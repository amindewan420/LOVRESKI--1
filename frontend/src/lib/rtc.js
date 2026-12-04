// WebRTC peer for 1:1 calls: trickle ICE, ICE-restart reconnects, adaptive outgoing quality.
export const VIDEO_CONSTRAINTS = (facingMode = "user") => ({
  facingMode,
  width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 },
});
const MAX_BITRATE = 2_500_000;

export async function getCallMedia({ video, facingMode = "user" }) {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: video ? VIDEO_CONSTRAINTS(facingMode) : false,
  });
}

export function createPeer({ iceServers, stream, polite, sendSignal, onRemoteStream, onStateChange }) {
  const pc = new RTCPeerConnection({ iceServers, iceCandidatePoolSize: 4 });
  const remote = new MediaStream();
  const pending = [];
  let makingOffer = false;
  let closed = false;

  stream.getTracks().forEach((t) => pc.addTrack(t, stream));
  // Voice-only side must still be able to receive the other person's video.
  if (!stream.getVideoTracks().length) pc.addTransceiver("video", { direction: "recvonly" });
  pc.ontrack = (e) => {
    if (!remote.getTracks().includes(e.track)) remote.addTrack(e.track);
    onRemoteStream?.(remote);
  };
  pc.onicecandidate = (e) => { if (e.candidate) sendSignal({ type: "candidate", candidate: e.candidate.toJSON() }); };
  pc.onconnectionstatechange = () => onStateChange?.(pc.connectionState);

  const offer = async (iceRestart = false) => {
    try {
      makingOffer = true;
      await pc.setLocalDescription(await pc.createOffer({ iceRestart }));
      sendSignal({ type: "description", description: pc.localDescription.toJSON() });
    } finally { makingOffer = false; }
  };

  // "Perfect negotiation": the polite side (callee) yields on offer collisions.
  const handleSignal = async (sig) => {
    if (closed || !sig) return;
    if (sig.type === "description") {
      const desc = sig.description;
      const collision = desc.type === "offer" && (makingOffer || pc.signalingState !== "stable");
      if (collision && !polite) return;
      await pc.setRemoteDescription(desc);
      while (pending.length) { try { await pc.addIceCandidate(pending.shift()); } catch { /* stale */ } }
      if (desc.type === "offer") {
        await pc.setLocalDescription(await pc.createAnswer());
        sendSignal({ type: "description", description: pc.localDescription.toJSON() });
      }
    } else if (sig.type === "candidate") {
      if (!pc.remoteDescription) pending.push(sig.candidate);
      else { try { await pc.addIceCandidate(sig.candidate); } catch { /* ignore */ } }
    }
  };

  const videoSender = () => pc.getSenders().find((s) => s.track?.kind === "video");

  // Lower resolution when the uplink is weak, restore it when it recovers.
  let lastScale = 1;
  const adaptTimer = setInterval(async () => {
    const sender = videoSender();
    if (!sender || pc.connectionState !== "connected") return;
    let bitrate = null;
    (await pc.getStats()).forEach((r) => {
      if (r.type === "candidate-pair" && r.nominated && r.availableOutgoingBitrate) bitrate = r.availableOutgoingBitrate;
    });
    if (!bitrate) return;
    const scale = bitrate < 300_000 ? 4 : bitrate < 900_000 ? 2 : 1;
    if (scale === lastScale) return;
    lastScale = scale;
    const params = sender.getParameters();
    if (!params.encodings?.length) params.encodings = [{}];
    params.encodings[0].scaleResolutionDownBy = scale;
    params.encodings[0].maxBitrate = MAX_BITRATE / scale;
    try { await sender.setParameters(params); } catch { /* unsupported */ }
  }, 4000);

  const replaceVideoTrack = async (track) => { await videoSender()?.replaceTrack(track); };

  const close = () => {
    closed = true;
    clearInterval(adaptTimer);
    try { pc.close(); } catch { /* noop */ }
  };

  return { pc, offer, restart: () => offer(true), handleSignal, replaceVideoTrack, close };
}
