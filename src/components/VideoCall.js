import React, { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "react-toastify";
import "react-toastify/ReactToastify.css";
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  Wifi,
  WifiOff,
  AlertTriangle,
  Loader2,
  RefreshCw,
} from "lucide-react";
import ConfirmModal from "./ConfirmModal";
import "../App.css";

const SIGNALING_URL =
  process.env.REACT_APP_SIGNALING_URL || "ws://localhost:3002";

const ICE_SERVERS = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    {
      urls: "turn:openrelay.metered.ca:80",
      username: "openrelayproject",
      credential: "openrelayproject",
    },
    {
      urls: "turn:openrelay.metered.ca:443",
      username: "openrelayproject",
      credential: "openrelayproject",
    },
  ],
};

const WAITING_HINT_MS = 12000;

/**
 * role = "doctor" | "patient"
 * - doctor: audio-only, receives patient/device video full-screen
 * - patient: sends video + audio, does NOT receive/render doctor's video
 */
function VideoCall({
  meetingId: propMeetingId,
  patientId: propPatientId,
  onMeetingLeave,
  setMeetingJoined,
  onDeviceFeedLive,
  role = "patient",
  autoJoin = false,
}) {
  const isDoctor = role === "doctor";

  const { meetingid, patientid } = useParams();
  const meetingId = propMeetingId || meetingid;
  const patientId = propPatientId || patientid;
  const navigate = useNavigate();

  const [joined, setJoined] = useState(false);
  const [joining, setJoining] = useState(false);
  const [micOn, setMicOn] = useState(true);
  const [peerIds, setPeerIds] = useState([]);
  const [endOpen, setEndOpen] = useState(false);

  // Connection diagnostics for the doctor UI
  const [signalingState, setSignalingState] = useState("idle"); // idle|connecting|connected|disconnected|error
  const [mediaState, setMediaState] = useState("idle"); // idle|requesting|ready|denied
  const [deviceState, setDeviceState] = useState("waiting"); // waiting|joined|connecting|live|disconnected|failed
  const [peerConnectionState, setPeerConnectionState] = useState("");
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [statusDetail, setStatusDetail] = useState("");
  const [lastError, setLastError] = useState("");
  const [waitHintVisible, setWaitHintVisible] = useState(false);

  const wsRef = useRef(null);
  const localStreamRef = useRef(null);
  const localVideoRef = useRef(null);
  const peersRef = useRef(new Map());
  const remoteVideosRef = useRef(new Map());
  const waitTimerRef = useRef(null);
  const deviceToastShownRef = useRef(false);
  const userIdRef = useRef(
    `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );

  const clearWaitTimer = useCallback(() => {
    if (waitTimerRef.current) {
      clearTimeout(waitTimerRef.current);
      waitTimerRef.current = null;
    }
  }, []);

  const startWaitTimer = useCallback(() => {
    clearWaitTimer();
    setWaitHintVisible(false);
    waitTimerRef.current = setTimeout(() => {
      setWaitHintVisible(true);
      setStatusDetail(
        `No device has joined meeting "${meetingId || "—"}" yet. Confirm the device is online and using this exact meeting ID.`
      );
    }, WAITING_HINT_MS);
  }, [clearWaitTimer, meetingId]);

  const markDeviceJoined = useCallback((peerId) => {
    clearWaitTimer();
    setWaitHintVisible(false);
    setDeviceState((prev) => (prev === "live" ? prev : "joined"));
    setStatusDetail(`Device signaling connected (${peerId}). Negotiating video…`);
    deviceToastShownRef.current = true;
  }, [clearWaitTimer]);

  const markDeviceLive = useCallback((peerId) => {
    clearWaitTimer();
    setWaitHintVisible(false);
    setHasRemoteVideo(true);
    setDeviceState("live");
    setStatusDetail(`Live video from device (${peerId})`);
    onDeviceFeedLive?.(true);
  }, [clearWaitTimer, onDeviceFeedLive]);

  const markDeviceDisconnected = useCallback((peerId, reason = "Device left the meeting") => {
    setHasRemoteVideo(false);
    setDeviceState("disconnected");
    setPeerConnectionState("");
    setStatusDetail(reason);
    deviceToastShownRef.current = false;
    onDeviceFeedLive?.(false);
    toast.warn(reason);
    if (isDoctor) startWaitTimer();
    console.warn("[VideoCall] device disconnected:", peerId, reason);
  }, [isDoctor, onDeviceFeedLive, startWaitTimer]);

  // ---------- Peer management ----------
  const removePeer = useCallback((remoteUserId, reason) => {
    const peer = peersRef.current.get(remoteUserId);
    if (peer) {
      peer.pc.close();
      peersRef.current.delete(remoteUserId);
    }
    remoteVideosRef.current.delete(remoteUserId);
    setPeerIds((prev) => {
      const next = prev.filter((id) => id !== remoteUserId);
      if (next.length === 0) {
        markDeviceDisconnected(
          remoteUserId,
          reason || "Video disconnected — device left or link dropped"
        );
      }
      return next;
    });
  }, [markDeviceDisconnected]);

  const createPeer = useCallback(
    (remoteUserId, stream) => {
      const existing = peersRef.current.get(remoteUserId);
      if (existing) {
        return existing.pc;
      }

      const pc = new RTCPeerConnection(ICE_SERVERS);
      const remoteStream = new MediaStream();

      if (stream) {
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      }

      // Doctor is audio-only — still negotiate receive-only video
      if (!stream?.getVideoTracks()?.length) {
        pc.addTransceiver("video", { direction: "recvonly" });
      }

      pc.ontrack = (event) => {
        console.log("[VideoCall] remote track from", remoteUserId, event.track.kind);

        if (event.track && !remoteStream.getTracks().includes(event.track)) {
          remoteStream.addTrack(event.track);
        }

        if (event.track?.kind === "video") {
          markDeviceLive(remoteUserId);
          event.track.onmute = () => {
            setStatusDetail("Device video muted/paused");
          };
          event.track.onunmute = () => {
            setDeviceState("live");
            setHasRemoteVideo(true);
            setStatusDetail(`Live video from device (${remoteUserId})`);
            onDeviceFeedLive?.(true);
          };
          event.track.onended = () => {
            markDeviceDisconnected(remoteUserId, "Device camera track ended");
          };
        }

        const videoEl = remoteVideosRef.current.get(remoteUserId);
        if (videoEl && videoEl.srcObject !== remoteStream) {
          videoEl.srcObject = remoteStream;
          videoEl.play().catch((e) => {
            if (e.name !== "AbortError") {
              console.error("[VideoCall] play error:", e);
              setLastError(`Could not play device video: ${e.message || e.name}`);
            }
          });
        }
      };

      pc.onicecandidate = (event) => {
        if (event.candidate && wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: "ice-candidate",
              target: remoteUserId,
              candidate: event.candidate,
            })
          );
        }
      };

      pc.onconnectionstatechange = () => {
        const state = pc.connectionState;
        console.log(`[VideoCall] peer ${remoteUserId}:`, state);
        setPeerConnectionState(state);

        if (state === "connecting" || state === "checking") {
          setDeviceState((prev) => (prev === "live" ? prev : "connecting"));
          setStatusDetail(`Connecting media to device (${state})…`);
        } else if (state === "connected") {
          setDeviceState((prev) => (hasRemoteVideo || prev === "live" ? "live" : "connecting"));
          setStatusDetail(
            hasRemoteVideo
              ? `Live video from device (${remoteUserId})`
              : "Media connected — waiting for camera track from device…"
          );
        } else if (state === "disconnected") {
          setDeviceState("disconnected");
          setStatusDetail("Media link unstable — trying to recover…");
          toast.warn("Device video connection interrupted");
        } else if (state === "failed") {
          setDeviceState("failed");
          setLastError("WebRTC connection failed. Check network/firewall or rejoin.");
          setStatusDetail("Video connection failed");
          toast.error("Device video connection failed");
          removePeer(remoteUserId, "Video connection failed");
        } else if (state === "closed") {
          removePeer(remoteUserId, "Video disconnected from device");
        }
      };

      pc.oniceconnectionstatechange = () => {
        console.log(`[VideoCall] ICE ${remoteUserId}:`, pc.iceConnectionState);
        if (pc.iceConnectionState === "failed") {
          setLastError("ICE negotiation failed — device may be on another network without TURN.");
          setDeviceState("failed");
        }
      };

      // Doctor is polite: on offer glare, roll back and accept the device offer.
      peersRef.current.set(remoteUserId, {
        pc,
        remoteStream,
        makingOffer: false,
        polite: isDoctor,
      });
      return pc;
    },
    [hasRemoteVideo, isDoctor, markDeviceLive, markDeviceDisconnected, onDeviceFeedLive, removePeer]
  );

  // Non-doctor (e.g. browser patient role) may still late-join with an offer.
  // Doctor/web is answer-only — device always initiates media negotiation.
  const sendOfferToPeer = useCallback(
    async (remoteUserId, stream) => {
      if (isDoctor) {
        console.log("[VideoCall] doctor is answer-only; not sending offer to", remoteUserId);
        return;
      }

      const pc = createPeer(remoteUserId, stream);
      const peer = peersRef.current.get(remoteUserId);
      if (!peer) return;

      if (peer.makingOffer || pc.signalingState !== "stable") {
        console.log(
          "[VideoCall] skip offer; state=",
          pc.signalingState,
          "makingOffer=",
          peer.makingOffer
        );
        return;
      }

      peer.makingOffer = true;
      try {
        setDeviceState((prev) => (prev === "live" ? prev : "connecting"));
        setStatusDetail(`Sending connection offer (${remoteUserId})…`);
        const offer = await pc.createOffer();

        if (pc.signalingState !== "stable") {
          console.log("[VideoCall] abort local offer; signaling moved to", pc.signalingState);
          return;
        }

        await pc.setLocalDescription(offer);
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: "offer",
              target: remoteUserId,
              sdp: pc.localDescription,
            })
          );
          console.log("[VideoCall] sent offer to", remoteUserId);
        } else {
          setLastError("Signaling socket closed while sending offer");
        }
      } catch (err) {
        console.error("[VideoCall] offer error:", remoteUserId, err);
        setLastError(`Failed to start video negotiation: ${err.message || err}`);
        setDeviceState("failed");
        toast.error("Could not start device video negotiation");
      } finally {
        peer.makingOffer = false;
      }
    },
    [createPeer, isDoctor]
  );

  const handleSignalMessage = useCallback(
    async (msg) => {
      const { type, from, sdp, candidate, peers } = msg;

      if (type === "joined") {
        const stream = localStreamRef.current;
        const list = peers || [];
        setPeerIds(list);
        if (list.length === 0) {
          setDeviceState("waiting");
          setStatusDetail(
            `Joined meeting "${meetingId || "—"}". Waiting for device to connect to this same meeting ID…`
          );
          if (isDoctor) startWaitTimer();
        } else if (isDoctor) {
          // Device already in room: prepare PC and wait for device offer (no web offer)
          for (const peerId of list) {
            markDeviceJoined(peerId);
            createPeer(peerId, stream);
            setDeviceState("joined");
            setStatusDetail(
              `Device already in meeting (${peerId}). Waiting for device to start video offer…`
            );
          }
        } else {
          for (const peerId of list) {
            markDeviceJoined(peerId);
            await sendOfferToPeer(peerId, stream);
          }
        }
      } else if (type === "user-joined") {
        setPeerIds((prev) => (prev.includes(from) ? prev : [...prev, from]));
        markDeviceJoined(from);
        createPeer(from, localStreamRef.current);
        if (isDoctor) {
          setStatusDetail(
            `Device joined (${from}). Waiting for device to start video offer…`
          );
        }
      } else if (type === "offer") {
        setPeerIds((prev) => (prev.includes(from) ? prev : [...prev, from]));
        markDeviceJoined(from);
        const stream = localStreamRef.current;
        createPeer(from, stream);
        const peer = peersRef.current.get(from);
        if (!peer) return;
        const { pc, polite, makingOffer } = peer;

        try {
          const offerCollision =
            makingOffer || pc.signalingState !== "stable";

          if (offerCollision) {
            if (!polite) {
              console.warn(
                "[VideoCall] glare: ignoring remote offer (impolite). state=",
                pc.signalingState
              );
              return;
            }
            console.warn(
              "[VideoCall] glare: polite rollback, accepting remote offer. state=",
              pc.signalingState
            );
            setStatusDetail(`Resolving connection glare with device (${from})…`);
            await Promise.all([
              pc.setLocalDescription({ type: "rollback" }),
              pc.setRemoteDescription(new RTCSessionDescription(sdp)),
            ]);
          } else {
            setDeviceState("connecting");
            setStatusDetail(`Answering device video offer (${from})…`);
            await pc.setRemoteDescription(new RTCSessionDescription(sdp));
          }

          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(
              JSON.stringify({ type: "answer", target: from, sdp: pc.localDescription })
            );
          }
          console.log("[VideoCall] sent answer to", from);
        } catch (err) {
          console.error("[VideoCall] answer error:", from, err);
          setLastError(`Failed to answer device: ${err.message || err}`);
          setDeviceState("failed");
          toast.error("Could not complete device video handshake");
        }
      } else if (type === "answer") {
        const peer = peersRef.current.get(from);
        if (!peer) return;

        // Doctor is answer-only; answers from device are unexpected / stale
        if (isDoctor || peer.pc.signalingState !== "have-local-offer") {
          console.warn(
            "[VideoCall] ignoring answer; state=",
            peer.pc.signalingState,
            "isDoctor=",
            isDoctor
          );
          return;
        }

        try {
          await peer.pc.setRemoteDescription(new RTCSessionDescription(sdp));
          setStatusDetail(`Peer accepted connection (${from}). Waiting for camera…`);
        } catch (err) {
          console.error("[VideoCall] setRemote answer error:", err);
          setLastError(`Invalid answer from peer: ${err.message || err}`);
        }
      } else if (type === "ice-candidate") {
        const peer = peersRef.current.get(from);
        if (peer) {
          try {
            await peer.pc.addIceCandidate(new RTCIceCandidate(candidate));
          } catch (e) {
            console.error("[VideoCall] ICE add error:", e);
          }
        }
      } else if (type === "user-left") {
        removePeer(from, "Video disconnected — device left the meeting");
      }
    },
    [
      createPeer,
      isDoctor,
      markDeviceJoined,
      meetingId,
      removePeer,
      sendOfferToPeer,
      startWaitTimer,
    ]
  );

  // ---------- Join ----------
  const joinCall = useCallback(async () => {
    if (!meetingId) {
      setLastError("Missing meeting ID — open the exam from an appointment link.");
      toast.error("Missing meeting ID");
      return;
    }

    setJoining(true);
    setLastError("");
    setHasRemoteVideo(false);
    setDeviceState("waiting");
    setPeerConnectionState("");
    setMediaState("requesting");
    setSignalingState("connecting");
    setStatusDetail("Requesting microphone permission…");
    deviceToastShownRef.current = false;

    let stream = null;
    try {
      const constraints = isDoctor
        ? { video: false, audio: true }
        : { video: true, audio: true };

      stream = await navigator.mediaDevices.getUserMedia(constraints);
      localStreamRef.current = stream;
      setMediaState("ready");

      if (!isDoctor && localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }
    } catch (err) {
      console.error("[VideoCall] media error:", err);
      setMediaState("denied");
      setSignalingState("idle");
      setJoining(false);
      const msg = isDoctor
        ? "Microphone permission denied — allow mic access and try again."
        : "Camera/mic permission denied — allow access and try again.";
      setLastError(msg);
      toast.error(msg);
      return;
    }

    setStatusDetail(`Connecting to signaling server… (${SIGNALING_URL})`);
    let ws;
    try {
      ws = new WebSocket(SIGNALING_URL);
    } catch (err) {
      setSignalingState("error");
      setJoining(false);
      setLastError(`Could not open signaling socket: ${err.message || err}`);
      toast.error("Could not reach video signaling server");
      return;
    }

    wsRef.current = ws;

    ws.onopen = () => {
      setSignalingState("connected");
      setStatusDetail(`Signaling connected. Joining meeting "${meetingId}"…`);
      try {
        ws.send(
          JSON.stringify({
            type: "join",
            roomId: meetingId,
            userId: userIdRef.current,
            role,
          })
        );
        setJoined(true);
        setJoining(false);
        setMeetingJoined?.(true);
        if (isDoctor) startWaitTimer();
      } catch (err) {
        setLastError(`Failed to join meeting room: ${err.message || err}`);
        toast.error("Failed to join meeting room");
      }
    };

    ws.onmessage = (event) => {
      try {
        handleSignalMessage(JSON.parse(event.data));
      } catch (e) {
        console.error("[VideoCall] WS parse error:", e);
        setLastError("Received invalid signaling message");
      }
    };

    ws.onerror = (err) => {
      console.error("[VideoCall] WS error:", err);
      setSignalingState("error");
      setLastError(
        `Signaling error — cannot reach ${SIGNALING_URL}. Video cannot start without signaling.`
      );
      toast.error("Signaling server error — video unavailable");
      setJoining(false);
    };

    ws.onclose = () => {
      setSignalingState("disconnected");
      if (joined || joining) {
        setStatusDetail("Signaling disconnected");
        setDeviceState((prev) => (prev === "live" ? "disconnected" : prev));
        toast.warn("Lost connection to video signaling server");
      }
      setJoining(false);
    };
  }, [
    handleSignalMessage,
    isDoctor,
    joined,
    joining,
    meetingId,
    role,
    setMeetingJoined,
    startWaitTimer,
  ]);

  useEffect(() => {
    if (autoJoin && !joined && !joining && meetingId) {
      joinCall();
    }
  }, [autoJoin, joined, joining, meetingId, joinCall]);

  useEffect(() => () => clearWaitTimer(), [clearWaitTimer]);

  // ---------- Leave ----------
  const cleanupMediaAndSocket = useCallback(() => {
    clearWaitTimer();
    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: "leave" }));
        }
        wsRef.current.onclose = null;
        wsRef.current.close();
      } catch (_) {
        /* ignore */
      }
      wsRef.current = null;
    }
    peersRef.current.forEach(({ pc }) => pc.close());
    peersRef.current.clear();
    remoteVideosRef.current.clear();
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    setPeerIds([]);
    setHasRemoteVideo(false);
    setPeerConnectionState("");
    setDeviceState("waiting");
    setSignalingState("idle");
    setStatusDetail("");
    onDeviceFeedLive?.(false);
  }, [clearWaitTimer, onDeviceFeedLive]);

  const leaveCall = useCallback(() => {
    cleanupMediaAndSocket();
    setJoined(false);
    setMeetingJoined?.(false);
    onMeetingLeave?.();
    if (!autoJoin) navigate("/dashboard");
  }, [autoJoin, cleanupMediaAndSocket, navigate, onMeetingLeave, setMeetingJoined]);

  const retryConnection = useCallback(() => {
    cleanupMediaAndSocket();
    setJoined(false);
    setLastError("");
    setMeetingJoined?.(false);
    setTimeout(() => {
      joinCall();
    }, 200);
  }, [cleanupMediaAndSocket, joinCall, setMeetingJoined]);

  useEffect(() => {
    return () => {
      cleanupMediaAndSocket();
    };
  }, [cleanupMediaAndSocket]);

  const toggleMic = () => {
    const t = localStreamRef.current?.getAudioTracks()[0];
    if (t) {
      t.enabled = !t.enabled;
      setMicOn(t.enabled);
    }
  };

  const setRemoteVideoRef = (userId, el) => {
    if (!el) {
      remoteVideosRef.current.delete(userId);
      return;
    }
    remoteVideosRef.current.set(userId, el);

    const peer = peersRef.current.get(userId);
    if (peer && peer.remoteStream && el.srcObject !== peer.remoteStream) {
      el.srcObject = peer.remoteStream;
      el.play().catch((e) => {
        if (e.name !== "AbortError") console.error("[VideoCall] play error:", e);
      });
    }
  };

  const confirmLeave = () => {
    setEndOpen(false);
    setTimeout(() => leaveCall(), 200);
  };

  const statusBadge = useMemo(() => {
    if (deviceState === "live" && hasRemoteVideo) {
      return { tone: "ok", label: "Live", Icon: Video };
    }
    if (deviceState === "connecting" || deviceState === "joined") {
      return { tone: "warn", label: "Connecting device video…", Icon: Loader2 };
    }
    if (deviceState === "disconnected") {
      return { tone: "err", label: "Device video disconnected", Icon: VideoOff };
    }
    if (deviceState === "failed") {
      return { tone: "err", label: "Device video failed", Icon: AlertTriangle };
    }
    if (signalingState === "error" || signalingState === "disconnected") {
      return { tone: "err", label: "Signaling offline", Icon: WifiOff };
    }
    if (signalingState === "connected") {
      return { tone: "muted", label: "Waiting for device…", Icon: Wifi };
    }
    return { tone: "muted", label: "Not connected", Icon: WifiOff };
  }, [deviceState, hasRemoteVideo, signalingState]);

  // ---------- Render: Pre-join screen ----------
  if (!joined) {
    return (
      <div className="ts-exam-video-inner">
        <div className="ts-exam-join">
          <div className="ts-exam-join-icon">
            <Video size={28} />
          </div>
          <h3>{isDoctor ? "Join live exam" : "Connecting to device…"}</h3>
          <p>
            Meeting ID {meetingId || "—"}
            {patientId ? ` · Patient ${patientId}` : ""}
          </p>
          {lastError ? (
            <div className="ts-video-alert ts-video-alert-err" role="alert">
              <AlertTriangle size={16} />
              <span>{lastError}</span>
            </div>
          ) : null}
          <button
            type="button"
            onClick={joinCall}
            className="ts-btn ts-btn-primary"
            disabled={joining || !meetingId}
          >
            {joining ? "Connecting…" : isDoctor ? "Join exam" : "Start Streaming"}
          </button>
        </div>
      </div>
    );
  }

  // ---------- Render: Doctor view ----------
  if (isDoctor) {
    const BadgeIcon = statusBadge.Icon;
    const showVideo = peerIds.length > 0;

    return (
      <div className="ts-exam-video-inner">
        <div className="ts-exam-player">
          {showVideo ? (
            peerIds.map((peerId) => (
              <div className="ts-exam-participant" key={peerId}>
                <video
                  ref={(el) => setRemoteVideoRef(peerId, el)}
                  autoPlay
                  playsInline
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "cover",
                    background: "#000",
                  }}
                />
                {!hasRemoteVideo ? (
                  <div className="ts-video-overlay">
                    <Loader2 className="ts-spin" size={22} />
                    <strong>Device connected — waiting for camera feed</strong>
                    <span>{statusDetail || "Negotiating WebRTC…"}</span>
                  </div>
                ) : null}
              </div>
            ))
          ) : (
            <div className="ts-exam-participant ts-video-waiting">
              <div className="ts-video-waiting-card">
                {deviceState === "failed" || signalingState === "error" ? (
                  <AlertTriangle size={28} />
                ) : deviceState === "disconnected" ? (
                  <VideoOff size={28} />
                ) : (
                  <Loader2 className="ts-spin" size={28} />
                )}
                <h4>
                  {deviceState === "disconnected"
                    ? "Device video disconnected"
                    : deviceState === "failed"
                      ? "Device video failed"
                      : "Waiting for device camera"}
                </h4>
                <p>{statusDetail || "Waiting for the exam device to join this meeting…"}</p>
                <div className="ts-video-meta">
                  <span>Meeting ID: <strong>{meetingId || "—"}</strong></span>
                  <span>Signaling: <strong>{signalingState}</strong></span>
                  {peerConnectionState ? (
                    <span>WebRTC: <strong>{peerConnectionState}</strong></span>
                  ) : null}
                </div>
                {waitHintVisible ? (
                  <div className="ts-video-alert ts-video-alert-warn" role="status">
                    <AlertTriangle size={16} />
                    <span>
                      Still no device in this room. Stimulus can work on a separate channel while
                      video uses meeting ID signaling — make sure the device app is joined to
                      {" "}<strong>{meetingId}</strong>.
                    </span>
                  </div>
                ) : null}
                {lastError ? (
                  <div className="ts-video-alert ts-video-alert-err" role="alert">
                    <AlertTriangle size={16} />
                    <span>{lastError}</span>
                  </div>
                ) : null}
                {(deviceState === "failed" ||
                  deviceState === "disconnected" ||
                  signalingState === "error" ||
                  signalingState === "disconnected") && (
                  <button type="button" className="ts-btn ts-btn-primary" onClick={retryConnection}>
                    <RefreshCw size={14} />
                    Reconnect video
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Only show in-player status when not live — Live is the top panel indicator */}
          {!(deviceState === "live" && hasRemoteVideo) && (
            <div className={`ts-video-badge ts-video-badge-${statusBadge.tone}`}>
              <BadgeIcon
                size={14}
                className={
                  deviceState === "connecting" || deviceState === "joined"
                    ? "ts-spin"
                    : undefined
                }
              />
              <span>{statusBadge.label}</span>
            </div>
          )}
        </div>

        <div className="ts-exam-controls-bar">
          <button
            type="button"
            onClick={() => setEndOpen(true)}
            className="ts-btn ts-btn-danger"
          >
            End Appointment
          </button>
          <button type="button" onClick={toggleMic} className="ts-btn ts-btn-ghost">
            {micOn ? <Mic size={16} /> : <MicOff size={16} />}
            {micOn ? "Mute" : "Unmute"}
          </button>
          <span className="ts-video-inline-status">
            {hasRemoteVideo ? "Feed source: device camera" : "Feed source: none"}
          </span>
        </div>

        <ConfirmModal
          isOpen={endOpen}
          onClose={() => setEndOpen(false)}
          onConfirm={confirmLeave}
          title="End appointment?"
          message="This will leave the live exam. Unsaved exam data may be lost."
          confirmLabel="End Appointment"
          danger
        />
      </div>
    );
  }

  // ---------- Render: Patient view (device side) ----------
  return (
    <div className="ts-exam-video-inner">
      <div className="ts-exam-player">
        <div className="ts-exam-participant">
          <video
            ref={localVideoRef}
            autoPlay
            playsInline
            muted
            style={{ width: "100%", height: "100%", background: "#000" }}
          />
        </div>
        <div className={`ts-video-badge ts-video-badge-${signalingState === "connected" ? "ok" : "warn"}`}>
          <Wifi size={14} />
          <span>
            {signalingState === "connected"
              ? `Streaming to meeting ${meetingId || "—"}`
              : "Not connected to signaling"}
          </span>
        </div>
      </div>

      <div className="ts-exam-controls-bar">
        <span className="ts-video-inline-status">
          {signalingState === "connected" ? "Streaming to doctor" : "Connection issue"}
        </span>
        {!autoJoin && (
          <button
            type="button"
            onClick={() => setEndOpen(true)}
            className="ts-btn ts-btn-danger"
          >
            Leave
          </button>
        )}
      </div>

      {lastError ? (
        <div className="ts-video-alert ts-video-alert-err" role="alert" style={{ margin: "0.5rem" }}>
          <AlertTriangle size={16} />
          <span>{lastError}</span>
        </div>
      ) : null}

      <ConfirmModal
        isOpen={endOpen}
        onClose={() => setEndOpen(false)}
        onConfirm={confirmLeave}
        title="Leave this exam?"
        message="Any unsaved changes will be lost if you leave now."
        confirmLabel="Leave"
        danger
      />
    </div>
  );
}

export default VideoCall;
