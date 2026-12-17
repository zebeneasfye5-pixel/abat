import React, { useState, useRef, useEffect } from 'react';
import { Shield, Lock, Video, VideoOff, Mic, MicOff, PhoneOff, Check, Sparkles, KeyRound, Flame, Volume2, RefreshCw, Maximize2, Minimize2, Sun, Moon, Eye, Zap } from 'lucide-react';
import confetti from 'canvas-confetti';
import { UserProfile, ConfessionBooking } from '../types';
import {
  DEFAULT_FAST_RTC_CONFIG,
  fetchLiveKitToken,
  fetchWebRTCConfig,
  getCachedWebRTCConfig,
  getRealtimeWsUrl,
  verifySecretRoomPasscode,
} from '../services/api';
import { playChurchBell, speakBlessingPrayer } from '../utils/audio';
import { WsMediaAudioPlayer, WsMediaSender } from '../utils/wsMediaRelay';
import {
  NetworkTier,
  detectInitialNetworkTier,
  getAudioProfileForTier,
  classifyLiveNetworkTier,
  getVoiceOptimizedAudioConstraints,
  preferRobustOpusSdp,
  applyReceiverPlayoutHint,
  applySenderVoiceFirstQoS,
  extractPcQualityStats,
} from '../utils/networkAudio';
import {
  VideoEnhancerFilters,
  VideoLightMode,
  DetectedLighting,
  sampleElementBrightness,
  classifyBrightness,
  resolveVideoFilterCss,
  enhanceCameraTrackHardware,
  prewarmAudioPlayback,
  getSharedAudioContext,
} from '../utils/videoEnhancer';
import sacredSanctuaryImg from '../assets/images/sacred_confession_sanctuary_1794468348510.jpg';

async function applySecretSenderPriority(
  sender: RTCRtpSender | undefined,
  kind: 'audio' | 'video',
  tier: NetworkTier = 'good',
  voiceOnlyMode = false
) {
  await applySenderVoiceFirstQoS(sender, kind, {
    tier,
    preferredVideoBitrate: 900_000,
    preferredVideoFps: 30,
    voiceOnlyMode,
  });
}

interface SecretConfessionRoomProps {
  user: UserProfile;
  bookings: ConfessionBooking[];
  onCompleteConfession: (bookingId: string) => void;
}

export const SecretConfessionRoom: React.FC<SecretConfessionRoomProps> = ({
  user,
  bookings,
  onCompleteConfession,
}) => {
  const [passcode, setPasscode] = useState('');
  const [roomId, setRoomId] = useState('');
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Real MediaStream & Audio Meters
  const [isVideoOn, setIsVideoOn] = useState(true);
  const [isMicOn, setIsMicOn] = useState(true);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');

  // Real WebRTC & Peer State
  const [remoteUserConnected, setRemoteUserConnected] = useState(false);
  const [remoteUserName, setRemoteUserName] = useState<string>('');
  const [iceState, setIceState] = useState<string>('waiting');
  const [isVideoFullscreen, setIsVideoFullscreen] = useState(false);
  const [swapVideoFeed, setSwapVideoFeed] = useState(false);
  const [mediaPermissionMsg, setMediaPermissionMsg] = useState<string | null>(null);
  const [requestingMedia, setRequestingMedia] = useState(false);
  const [remoteRelayFrame, setRemoteRelayFrame] = useState<string | null>(null);
  const [remoteVideoHasFrames, setRemoteVideoHasFrames] = useState(false);
  const [remoteIsVideoOn, setRemoteIsVideoOn] = useState<boolean>(true);
  const [wsRelayActive, setWsRelayActive] = useState(false);
  const [videoRelayForced, setVideoRelayForced] = useState(false);
  const [audioRelayForced, setAudioRelayForced] = useState(false);
  const [webrtcAudioVerified, setWebrtcAudioVerified] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [liveKitActive, setLiveKitActive] = useState(false);
  const [initialNetInfo] = useState(() => detectInitialNetworkTier());
  const [networkTier, setNetworkTier] = useState<NetworkTier>(initialNetInfo.tier);
  const [liveRttMs, setLiveRttMs] = useState<number | null>(initialNetInfo.rttMs ?? null);
  const [voiceOnlyMode, setVoiceOnlyMode] = useState(false);
  const [lightMode, setLightMode] = useState<VideoLightMode>('auto');
  const [localDetectedLight, setLocalDetectedLight] = useState<DetectedLighting>('dim');
  const [remoteDetectedLight, setRemoteDetectedLight] = useState<DetectedLighting>('dim');

  // Confession Ritual Steps (1: ጸሎት, 2: መናዘዝ, 3: ቀኖና, 4: ፍትሐት)
  const [activeStep, setActiveStep] = useState<1 | 2 | 3 | 4>(1);
  const [confessionNotes, setConfessionNotes] = useState('');
  const [isBlessed, setIsBlessed] = useState(false);
  const [penancePrescription, setPenancePrescription] = useState('40 ጊዜ አቡነ ዘበሰማያት፣ ጾም በጸሎት፣ ከቂምና ቁጣ መራቅ');

  const selfPeerIdRef = useRef<string>(
    `secret-${user.id || 'u'}-${Math.random().toString(36).slice(2, 7)}`
  );
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const attachedRemoteAudioTrackIdRef = useRef<string | null>(null);
  const micMeterBarRef = useRef<HTMLDivElement | null>(null);
  const micMeterTextRef = useRef<HTMLSpanElement | null>(null);
  const videoBoxRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const liveKitRoomRef = useRef<any>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsAudioPlayerRef = useRef<WsMediaAudioPlayer | null>(null);
  const wsMediaSenderRef = useRef<WsMediaSender | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const micAnalyserSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const iceCandidatesQueue = useRef<RTCIceCandidateInit[]>([]);
  const pendingRenegotiationRef = useRef<boolean>(false);
  const remotePeerIdRef = useRef<string | null>(null);
  const remoteIsMicOnRef = useRef<boolean>(true);
  const webrtcAudioFlowingRef = useRef<boolean>(false);
  const inboundAudioStatsRef = useRef<{ bytes: number; stalledChecks: number }>({ bytes: 0, stalledChecks: 0 });
  const iceStateRef = useRef<string>(iceState);
  iceStateRef.current = iceState;
  const isMicOnRef = useRef(isMicOn);
  isMicOnRef.current = isMicOn;
  const isVideoOnRef = useRef(isVideoOn);
  isVideoOnRef.current = isVideoOn;
  const wsRelayActiveRef = useRef(wsRelayActive);
  wsRelayActiveRef.current = wsRelayActive;
  const videoRelayForcedRef = useRef(videoRelayForced);
  videoRelayForcedRef.current = videoRelayForced;
  const audioRelayForcedRef = useRef(audioRelayForced);
  audioRelayForcedRef.current = audioRelayForced;
  const remoteVideoHasFramesRef = useRef(remoteVideoHasFrames);
  remoteVideoHasFramesRef.current = remoteVideoHasFrames;
  const remoteIsVideoOnRef = useRef(remoteIsVideoOn);
  remoteIsVideoOnRef.current = remoteIsVideoOn;
  const liveKitActiveRef = useRef(liveKitActive);
  liveKitActiveRef.current = liveKitActive;
  const networkTierRef = useRef<NetworkTier>(networkTier);
  networkTierRef.current = networkTier;
  const voiceOnlyModeRef = useRef<boolean>(voiceOnlyMode);
  voiceOnlyModeRef.current = voiceOnlyMode;
  const wsRttMsRef = useRef<number | null>(liveRttMs);
  const lightModeRef = useRef<VideoLightMode>(lightMode);
  lightModeRef.current = lightMode;

  const syncSecretConnectionsQoS = (tier: NetworkTier, voiceOnly: boolean) => {
    wsAudioPlayerRef.current?.setNetworkTier(voiceOnly ? 'weak' : tier);
    if (pcRef.current) {
      applyReceiverPlayoutHint(pcRef.current, tier);
      pcRef.current.getSenders().forEach((sender) => {
        if (!sender.track) return;
        applySecretSenderPriority(sender, sender.track.kind === 'audio' ? 'audio' : 'video', tier, voiceOnly);
      });
    }
    if (liveKitRoomRef.current?.localParticipant) {
      liveKitRoomRef.current.localParticipant.trackPublications?.forEach((pub: any) => {
        if (pub.track?.sender) {
          applySecretSenderPriority(pub.track.sender, pub.track.kind === 'audio' ? 'audio' : 'video', tier, voiceOnly);
        }
      });
    }
    const videoTrack = streamRef.current?.getVideoTracks()[0];
    if (videoTrack && !voiceOnly) {
      if (tier === 'weak') {
        videoTrack
          .applyConstraints({ width: { ideal: 426, max: 640 }, height: { ideal: 240, max: 360 }, frameRate: { ideal: 12, max: 15 } })
          .catch(() => {});
      } else {
        videoTrack
          .applyConstraints({
            width: { ideal: tier === 'moderate' ? 640 : 1280 },
            height: { ideal: tier === 'moderate' ? 360 : 720 },
            frameRate: { ideal: tier === 'moderate' ? 20 : 30, max: 30 },
          })
          .catch(() => {});
      }
    }
  };

  const unlockSecretAudio = () => {
    prewarmAudioPlayback();
    wsAudioPlayerRef.current?.unlock().then((ok) => {
      if (ok) setAudioBlocked(false);
    });
    wsMediaSenderRef.current?.resumeAudio();
    if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
      audioContextRef.current.resume().catch(() => {});
    }
    if (remoteAudioRef.current && remoteStreamRef.current) {
      remoteAudioRef.current.muted = false;
      remoteAudioRef.current.volume = 1.0;
      const audioTrack = remoteStreamRef.current.getAudioTracks()[0];
      if (audioTrack && (attachedRemoteAudioTrackIdRef.current !== audioTrack.id || !remoteAudioRef.current.srcObject)) {
        attachedRemoteAudioTrackIdRef.current = audioTrack.id;
        remoteAudioRef.current.srcObject = new MediaStream([audioTrack]);
      }
      remoteAudioRef.current.play().then(() => setAudioBlocked(false)).catch(() => {});
    }
  };

  useEffect(() => {
    const onGesture = () => unlockSecretAudio();
    window.addEventListener('pointerdown', onGesture, { passive: true, capture: true });
    window.addEventListener('touchend', onGesture, { passive: true, capture: true });
    window.addEventListener('click', onGesture, { passive: true, capture: true });
    window.addEventListener('keydown', onGesture, { passive: true, capture: true });
    return () => {
      window.removeEventListener('pointerdown', onGesture, true);
      window.removeEventListener('touchend', onGesture, true);
      window.removeEventListener('click', onGesture, true);
      window.removeEventListener('keydown', onGesture, true);
    };
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsVideoFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (remoteVideoRef.current && remoteStreamRef.current) {
      if (remoteVideoRef.current.srcObject !== remoteStreamRef.current) {
        remoteVideoRef.current.srcObject = remoteStreamRef.current;
      }
      remoteVideoRef.current.muted = true;
      remoteVideoRef.current.play().catch(() => {});
    }
    if (remoteAudioRef.current && remoteStreamRef.current) {
      const audioTrack = remoteStreamRef.current.getAudioTracks()[0];
      if (audioTrack && (attachedRemoteAudioTrackIdRef.current !== audioTrack.id || !remoteAudioRef.current.srcObject)) {
        attachedRemoteAudioTrackIdRef.current = audioTrack.id;
        remoteAudioRef.current.srcObject = new MediaStream([audioTrack]);
      }
      remoteAudioRef.current.muted = false;
      remoteAudioRef.current.volume = 1.0;
      if (audioTrack) {
        remoteAudioRef.current
          .play()
          .then(() => setAudioBlocked(false))
          .catch(() => setAudioBlocked(true));
      }
    }
    if (localVideoRef.current && streamRef.current) {
      if (localVideoRef.current.srcObject !== streamRef.current) {
        localVideoRef.current.srcObject = streamRef.current;
      }
      localVideoRef.current.play().catch(() => {});
    }
    if (lightMode !== 'auto' || !isVideoOn) return;
    const poll = window.setInterval(() => {
      const luma = sampleElementBrightness(localVideoRef.current);
      if (luma !== null) {
        setLocalDetectedLight((prev) => classifyBrightness(luma, prev));
      }
    }, 1100);
    return () => clearInterval(poll);
  }, [remoteUserConnected, swapVideoFeed, isVideoOn, lightMode]);

  useEffect(() => {
    if (!isAuthenticated || !roomId) return;
    let isCancelled = false;

    const createPC = (rtcConfig: RTCConfiguration, ws: WebSocket, targetPeerId: string | null) => {
      if (pcRef.current) {
        pcRef.current.close();
      }
      const pc = new RTCPeerConnection({
        iceServers: rtcConfig.iceServers,
        iceCandidatePoolSize: 6,
        bundlePolicy: 'max-bundle',
        rtcpMuxPolicy: 'require',
      });
      pcRef.current = pc;

      const applyEncoderParams = (conn: RTCPeerConnection) => {
        applyReceiverPlayoutHint(conn, networkTierRef.current);
        conn.getSenders().forEach((sender) => {
          if (!sender.track) return;
          applySecretSenderPriority(
            sender,
            sender.track.kind === 'audio' ? 'audio' : 'video',
            networkTierRef.current,
            voiceOnlyModeRef.current
          );
        });
      };

      const stream = streamRef.current;
      if (stream && stream.getTracks().length > 0) {
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
        if (stream.getAudioTracks().length === 0) {
          pc.addTransceiver('audio', { direction: 'sendrecv' });
        }
        if (stream.getVideoTracks().length === 0) {
          pc.addTransceiver('video', { direction: 'sendrecv' });
        }
      } else {
        // Pre-allocate sendrecv transceivers so ICE/SDP connects immediately before camera/mic resolves
        pc.addTransceiver('audio', { direction: 'sendrecv' });
        pc.addTransceiver('video', { direction: 'sendrecv' });
      }

      const syncSecretRemoteTrack = (track: MediaStreamTrack) => {
        if (!remoteStreamRef.current) {
          remoteStreamRef.current = new MediaStream();
        }
        remoteStreamRef.current.getTracks().forEach((t) => {
          if (t.kind === track.kind && t.id !== track.id) {
            remoteStreamRef.current!.removeTrack(t);
          }
        });
        if (!remoteStreamRef.current.getTracks().some((t) => t.id === track.id)) {
          remoteStreamRef.current.addTrack(track);
        }
        const wrapped = new MediaStream(remoteStreamRef.current.getTracks());
        remoteStreamRef.current = wrapped;
        if (remoteVideoRef.current) {
          remoteVideoRef.current.srcObject = wrapped;
          remoteVideoRef.current.muted = true;
          remoteVideoRef.current.play().catch(() => {});
        }
        if (remoteAudioRef.current) {
          const audioTrack = wrapped.getAudioTracks()[0];
          if (audioTrack && (attachedRemoteAudioTrackIdRef.current !== audioTrack.id || !remoteAudioRef.current.srcObject)) {
            attachedRemoteAudioTrackIdRef.current = audioTrack.id;
            remoteAudioRef.current.srcObject = new MediaStream([audioTrack]);
            remoteAudioRef.current.muted = false;
            remoteAudioRef.current.volume = 1.0;
            remoteAudioRef.current
              .play()
              .then(() => setAudioBlocked(false))
              .catch(() => setAudioBlocked(true));
          } else if (audioTrack && remoteAudioRef.current.paused) {
            remoteAudioRef.current.play().then(() => setAudioBlocked(false)).catch(() => {});
          }
        }
        setRemoteUserConnected(true);
      };

      pc.ontrack = (event) => {
        syncSecretRemoteTrack(event.track);
        event.track.onunmute = () => syncSecretRemoteTrack(event.track);
      };

      pc.onicecandidate = (event) => {
        if (event.candidate && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'webrtc-signal',
              roomId,
              targetPeerId: remotePeerIdRef.current || targetPeerId,
              signal: { candidate: event.candidate },
            })
          );
        }
      };

      const handleConnState = () => {
        const state =
          pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed'
            ? pc.iceConnectionState
            : pc.connectionState || pc.iceConnectionState;
        setIceState(state);
        if (state === 'connected' || state === 'completed') {
          applyEncoderParams(pc);
        } else if (
          pc.iceConnectionState === 'disconnected' ||
          pc.connectionState === 'disconnected' ||
          pc.iceConnectionState === 'failed' ||
          pc.connectionState === 'failed'
        ) {
          setWebrtcAudioVerified(false);
          setWsRelayActive(true);
          if (pc.iceConnectionState === 'failed' || pc.connectionState === 'failed') {
            try {
              pc.restartIce();
            } catch {}
          }
        }
      };

      pc.oniceconnectionstatechange = handleConnState;
      pc.onconnectionstatechange = handleConnState;
      pc.onsignalingstatechange = async () => {
        if (
          pc.signalingState === 'stable' &&
          pendingRenegotiationRef.current &&
          ws.readyState === WebSocket.OPEN &&
          !liveKitRoomRef.current
        ) {
          pendingRenegotiationRef.current = false;
          try {
            const offer = await pc.createOffer();
            const profile = getAudioProfileForTier(networkTierRef.current);
            const tunedSdp = preferRobustOpusSdp(offer.sdp, {
              maxAverageBitrate: profile.opusMaxBitrate,
              ptime: profile.opusPtime,
              useDtx: profile.opusDtx,
            });
            const tunedOffer = tunedSdp ? { type: offer.type, sdp: tunedSdp } : offer;
            await pc.setLocalDescription(tunedOffer);
            ws.send(
              JSON.stringify({
                type: 'webrtc-signal',
                roomId,
                targetPeerId: remotePeerIdRef.current || targetPeerId,
                signal: { sdp: tunedOffer },
              })
            );
          } catch {}
        }
      };

      return pc;
    };

    const flushIce = async (pc: RTCPeerConnection) => {
      const q = iceCandidatesQueue.current;
      iceCandidatesQueue.current = [];
      for (const c of q) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(c));
        } catch {}
      }
    };

    const bootSecretCall = async () => {
      prewarmAudioPlayback();
      if (!wsAudioPlayerRef.current) {
        wsAudioPlayerRef.current = new WsMediaAudioPlayer((blocked) => setAudioBlocked(blocked));
        wsAudioPlayerRef.current.setNetworkTier(voiceOnlyModeRef.current ? 'weak' : networkTierRef.current);
      }

      let reconnectTimer: number | null = null;
      let keepaliveTimer: number | null = null;

      // Launch ICE/SFU config, Camera+Mic, and Signaling WebSocket IN PARALLEL!
      const cachedExt = getCachedWebRTCConfig();
      const rtcConfigPromise = cachedExt ? Promise.resolve(cachedExt) : fetchWebRTCConfig();
      let lkImportPromise: Promise<typeof import('livekit-client')> | null = null;

      const publishSecretStreamToLiveKit = async (lkRoom: any, Track: any, mediaStream: MediaStream) => {
        await Promise.all(
          mediaStream.getTracks().map(async (t) => {
            try {
              if (t.kind === 'audio') {
                const existing = lkRoom.localParticipant.getTrackPublication(Track.Source.Microphone);
                if (existing?.track) {
                  await existing.track.replaceTrack(t, true);
                } else {
                  const pub = await lkRoom.localParticipant.publishTrack(t, {
                    source: Track.Source.Microphone,
                    dtx: false,
                    red: true,
                    audioPreset: { maxBitrate: 40_000 },
                  });
                  if (pub?.track?.sender) applySecretSenderPriority(pub.track.sender, 'audio');
                }
              } else if (t.kind === 'video') {
                const existing = lkRoom.localParticipant.getTrackPublication(Track.Source.Camera);
                if (existing?.track) {
                  await existing.track.replaceTrack(t, true);
                } else {
                  const pub = await lkRoom.localParticipant.publishTrack(t, {
                    source: Track.Source.Camera,
                    simulcast: true,
                    videoEncoding: {
                      maxBitrate: 900_000,
                      maxFramerate: 30,
                    },
                    degradationPreference: 'maintain-framerate',
                  });
                  if (pub?.track?.sender) applySecretSenderPriority(pub.track.sender, 'video');
                }
              }
            } catch {}
          })
        );
      };

      const acquireSecretMedia = async (): Promise<MediaStream | null> => {
        let stream: MediaStream | null = null;
        if (navigator.mediaDevices?.getUserMedia) {
          const hdAudio = getVoiceOptimizedAudioConstraints();
          const initialTier = networkTierRef.current;
          const candidates: MediaStreamConstraints[] = [
            {
              video: {
                facingMode: 'user',
                width: { ideal: initialTier === 'weak' ? 426 : 1280, min: 240 },
                height: { ideal: initialTier === 'weak' ? 240 : 720, min: 180 },
                frameRate: { ideal: initialTier === 'weak' ? 15 : 30, max: 30 },
              },
              audio: hdAudio,
            },
            { video: { facingMode: 'user' }, audio: hdAudio },
            { video: true, audio: true },
            { audio: hdAudio },
            { video: true },
          ];
          for (const c of candidates) {
            try {
              stream = await navigator.mediaDevices.getUserMedia(c);
              break;
            } catch {}
          }
        }

        if (isCancelled) {
          stream?.getTracks().forEach((t) => t.stop());
          return null;
        }

        if (stream) {
          streamRef.current = stream;
          const hasVideo = stream.getVideoTracks().length > 0;
          const hasAudio = stream.getAudioTracks().length > 0;
          isVideoOnRef.current = hasVideo;
          isMicOnRef.current = hasAudio;
          setIsVideoOn(hasVideo);
          setIsMicOn(hasAudio);
          setMediaPermissionMsg(hasVideo ? null : 'ካሜራው አልተፈቀደም፤ ከታች «ካሜራ ፍቀድ» የሚለውን ይንኩ።');
          if (hasVideo) {
            enhanceCameraTrackHardware(stream.getVideoTracks()[0], lightModeRef.current);
          }
          if (localVideoRef.current) {
            localVideoRef.current.srcObject = stream;
            localVideoRef.current.play().catch(() => {});
          }

          if (hasAudio) {
            try {
              const ctx = getSharedAudioContext();
              if (ctx) {
                audioContextRef.current = ctx;
                if (ctx.state === 'suspended') ctx.resume().catch(() => {});
                try {
                  micAnalyserSourceRef.current?.disconnect();
                } catch {}
                const source = ctx.createMediaStreamSource(new MediaStream([stream.getAudioTracks()[0]]));
                const analyser = ctx.createAnalyser();
                analyser.fftSize = 64;
                micAnalyserSourceRef.current = source;
                analyserRef.current = analyser;
                source.connect(analyser);

                const dataArray = new Uint8Array(analyser.frequencyBinCount);
                let lastMeterAt = 0;
                const updateVolume = (now = 0) => {
                  if (isCancelled) return;
                  if (now - lastMeterAt >= 70) {
                    lastMeterAt = now;
                    let pct = 0;
                    if (analyserRef.current && isMicOnRef.current) {
                      analyserRef.current.getByteFrequencyData(dataArray);
                      let sum = 0;
                      for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
                      pct = Math.min(100, Math.round((sum / dataArray.length / 128) * 100));
                    }
                    if (micMeterBarRef.current) micMeterBarRef.current.style.width = `${pct}%`;
                    if (micMeterTextRef.current) micMeterTextRef.current.textContent = `${pct}%`;
                  }
                  animationFrameRef.current = requestAnimationFrame(updateVolume);
                };
                animationFrameRef.current = requestAnimationFrame(updateVolume);
              }
            } catch {}
          }

          if (liveKitRoomRef.current) {
            try {
              const { Track } = await (lkImportPromise || import('livekit-client'));
              await publishSecretStreamToLiveKit(liveKitRoomRef.current, Track, stream);
            } catch {}
          } else if (pcRef.current) {
            let needsRenegotiation = false;
            for (const track of stream.getTracks()) {
              const matching = pcRef.current.getTransceivers().find(
                (tr) => tr.sender?.track?.kind === track.kind || tr.receiver?.track?.kind === track.kind
              );
              if (matching) {
                try {
                  if (matching.direction !== 'sendrecv') {
                    matching.direction = 'sendrecv';
                    needsRenegotiation = true;
                  }
                  await matching.sender.replaceTrack(track);
                } catch {
                  needsRenegotiation = true;
                }
              } else {
                pcRef.current.addTrack(track, stream);
                needsRenegotiation = true;
              }
            }
            if (needsRenegotiation) {
              if (pcRef.current.signalingState === 'stable' && wsRef.current?.readyState === WebSocket.OPEN) {
                try {
                  const offer = await pcRef.current.createOffer();
                  const profile = getAudioProfileForTier(networkTierRef.current);
                  const tunedSdp = preferRobustOpusSdp(offer.sdp, {
                    maxAverageBitrate: profile.opusMaxBitrate,
                    ptime: profile.opusPtime,
                    useDtx: profile.opusDtx,
                  });
                  const tunedOffer = tunedSdp ? { type: offer.type, sdp: tunedSdp } : offer;
                  await pcRef.current.setLocalDescription(tunedOffer);
                  wsRef.current.send(
                    JSON.stringify({
                      type: 'webrtc-signal',
                      roomId,
                      targetPeerId: remotePeerIdRef.current,
                      signal: { sdp: tunedOffer },
                    })
                  );
                } catch {}
              } else {
                pendingRenegotiationRef.current = true;
              }
            }
          }

          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(
              JSON.stringify({
                type: 'room-media-state',
                isMicOn: hasAudio && isMicOnRef.current,
                isVideoOn: hasVideo && isVideoOnRef.current,
              })
            );
          }
          return stream;
        } else {
          isVideoOnRef.current = false;
          isMicOnRef.current = false;
          setIsVideoOn(false);
          setIsMicOn(false);
          setMediaPermissionMsg('የቪዲዮ ካሜራ ፍቃድ አልተሰጠም፤ «ካሜራና ማይክ ፍቀድ» የሚለውን ይጫኑ።');
          return null;
        }
      };

      const mediaPromise = acquireSecretMedia();

      // Primary Transport: Connect via LiveKit SFU in parallel when configured on server
      const sfuConnectPromise = (async (): Promise<boolean> => {
        try {
          const rtcConfig = await rtcConfigPromise;
          if (isCancelled || !rtcConfig.sfuConfigured) {
            return false;
          }
          lkImportPromise = import('livekit-client');
          const [lkData, lkSdk] = await Promise.all([
            fetchLiveKitToken(
              roomId,
              selfPeerIdRef.current,
              user.baptismalName || user.fullName || 'ተሳታፊ',
              true
            ).catch(() => ({ sfuConfigured: false } as { sfuConfigured: boolean; url?: string; token?: string })),
            lkImportPromise,
          ]);
          if (isCancelled || !lkData.sfuConfigured || !lkData.url || !lkData.token) {
            return false;
          }

          const { Room, RoomEvent, Track, ConnectionState } = lkSdk;
          const lkRoom = new Room({
            adaptiveStream: { pixelDensity: 'screen' },
            dynacast: true,
            stopLocalTrackOnUnpublish: false,
            publishDefaults: {
              simulcast: true,
              dtx: false,
              red: true,
              audioPreset: { maxBitrate: 40_000 },
              videoEncoding: {
                maxBitrate: 900_000,
                maxFramerate: 30,
              },
              degradationPreference: 'maintain-framerate',
            },
          });
          liveKitRoomRef.current = lkRoom;

          const syncSecretLkParticipants = () => {
            const rp = Array.from(lkRoom.remoteParticipants.values())[0];
            if (!rp) {
              remoteStreamRef.current = null;
              attachedRemoteAudioTrackIdRef.current = null;
              if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
              setRemoteUserConnected(false);
              setRemoteUserName('');
              setRemoteVideoHasFrames(false);
              setIceState('waiting');
              return;
            }
            const tracks: MediaStreamTrack[] = [];
            rp.trackPublications.forEach((pub) => {
              if (pub.track?.mediaStreamTrack) {
                tracks.push(pub.track.mediaStreamTrack);
              }
            });
            const wrapped = new MediaStream(tracks);
            remoteStreamRef.current = wrapped;
            if (remoteVideoRef.current) {
              remoteVideoRef.current.srcObject = wrapped;
              remoteVideoRef.current.muted = true;
              remoteVideoRef.current.play().catch(() => {});
            }
            if (remoteAudioRef.current) {
              const audioTrack = wrapped.getAudioTracks()[0];
              if (audioTrack && (attachedRemoteAudioTrackIdRef.current !== audioTrack.id || !remoteAudioRef.current.srcObject)) {
                attachedRemoteAudioTrackIdRef.current = audioTrack.id;
                remoteAudioRef.current.srcObject = new MediaStream([audioTrack]);
                remoteAudioRef.current.muted = false;
                remoteAudioRef.current.volume = 1.0;
                remoteAudioRef.current
                  .play()
                  .then(() => setAudioBlocked(false))
                  .catch(() => setAudioBlocked(true));
              }
            }
            setRemoteRelayFrame(null);
            setRemoteUserName(rp.name || rp.identity || 'ተሳታፊ');
            setRemoteIsVideoOn(rp.isCameraEnabled);
            setRemoteUserConnected(true);
            setIceState('connected');
          };

          lkRoom
            .on(RoomEvent.ParticipantConnected, syncSecretLkParticipants)
            .on(RoomEvent.ParticipantDisconnected, syncSecretLkParticipants)
            .on(RoomEvent.TrackSubscribed, () => {
              syncSecretLkParticipants();
              unlockSecretAudio();
            })
            .on(RoomEvent.TrackUnsubscribed, syncSecretLkParticipants)
            .on(RoomEvent.TrackMuted, syncSecretLkParticipants)
            .on(RoomEvent.TrackUnmuted, syncSecretLkParticipants)
            .on(RoomEvent.LocalTrackPublished, (pub) => {
              if (pub.track?.sender) {
                applySecretSenderPriority(pub.track.sender, pub.track.kind === Track.Kind.Audio ? 'audio' : 'video');
              }
            })
            .on(RoomEvent.ConnectionStateChanged, (state) => {
              const connected = state === ConnectionState.Connected;
              setLiveKitActive(connected);
              if (connected) {
                wsMediaSenderRef.current?.stop();
                wsMediaSenderRef.current = null;
                setWsRelayActive(false);
                setVideoRelayForced(false);
                setAudioRelayForced(false);
              }
            })
            .on(RoomEvent.Disconnected, () => {
              setLiveKitActive(false);
            });

          await lkRoom.connect(lkData.url, lkData.token, {
            rtcConfig: { iceServers: rtcConfig.iceServers },
          });
          if (isCancelled) {
            lkRoom.disconnect();
            liveKitRoomRef.current = null;
            return false;
          }
          setLiveKitActive(true);
          wsMediaSenderRef.current?.stop();
          wsMediaSenderRef.current = null;
          setWsRelayActive(false);
          setVideoRelayForced(false);
          setAudioRelayForced(false);
          if (pcRef.current) {
            pcRef.current.close();
            pcRef.current = null;
          }

          syncSecretLkParticipants();
          const stream = streamRef.current || (await mediaPromise);
          if (stream && !isCancelled) {
            await publishSecretStreamToLiveKit(lkRoom, Track, stream);
            syncSecretLkParticipants();
          }
          return true;
        } catch (err) {
          if (liveKitRoomRef.current) {
            try {
              liveKitRoomRef.current.disconnect();
            } catch {}
            liveKitRoomRef.current = null;
          }
          setLiveKitActive(false);
          console.warn('Secret Room LiveKit fallback to WebRTC/WS:', err);
          return false;
        }
      })();

      const connectSecretWs = () => {
        if (isCancelled) return;
        const ws = new WebSocket(getRealtimeWsUrl());
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.onopen = () => {
          if (isCancelled) {
            ws.close();
            return;
          }
          setWsConnected(true);
          ws.send(
            JSON.stringify({
              type: 'join-room',
              roomId,
              userId: selfPeerIdRef.current,
              userName: user.fullName,
              baptismalName: user.baptismalName || user.fullName,
              role: user.role === 'priest' ? 'priest' : 'child',
              isMicOn: isMicOnRef.current && Boolean(streamRef.current?.getAudioTracks().length),
              isVideoOn: !voiceOnlyModeRef.current && Boolean(streamRef.current?.getVideoTracks().length),
            })
          );
          ws.send(JSON.stringify({ type: 'ws-ping', t: Date.now() }));
          if (keepaliveTimer) clearInterval(keepaliveTimer);
          keepaliveTimer = window.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'ws-ping', t: Date.now() }));
            }
          }, 7000);
        };

        ws.onclose = () => {
          setWsConnected(false);
          if (keepaliveTimer) clearInterval(keepaliveTimer);
          if (!isCancelled) {
            reconnectTimer = window.setTimeout(connectSecretWs, 800);
          }
        };

        ws.onmessage = async (event) => {
          if (event.data instanceof ArrayBuffer) {
            if (liveKitRoomRef.current) return;
            wsAudioPlayerRef.current?.playBinaryFrame(
              event.data,
              (senderPeerId) => {
                if (senderPeerId === selfPeerIdRef.current) return true;
                return Boolean(
                  (iceStateRef.current === 'connected' || iceStateRef.current === 'completed') &&
                    webrtcAudioFlowingRef.current &&
                    remoteStreamRef.current?.getAudioTracks().some((t) => t.readyState === 'live' && !t.muted)
                );
              },
              false
            );
            return;
          }

          try {
            const data = JSON.parse(event.data);

            if (data.type === 'ws-pong') {
              if (typeof data.t === 'number') {
                const measured = Math.max(1, Math.min(9999, Date.now() - data.t));
                wsRttMsRef.current = measured;
                setLiveRttMs((prev) => (prev === null ? measured : Math.round(prev * 0.45 + measured * 0.55)));
                if (!remotePeerIdRef.current) {
                  const nextTier = classifyLiveNetworkTier({ rttMs: null, lossPct: 0, wsRttMs: measured });
                  if (nextTier !== networkTierRef.current) {
                    setNetworkTier(nextTier);
                    wsAudioPlayerRef.current?.setNetworkTier(voiceOnlyModeRef.current ? 'weak' : nextTier);
                  }
                }
              }
              return;
            } else if (data.type === 'request-video-relay') {
              if (liveKitRoomRef.current || !data.senderPeerId || data.senderPeerId === selfPeerIdRef.current) return;
              setVideoRelayForced(true);
              return;
            } else if (data.type === 'request-audio-relay') {
              if (liveKitRoomRef.current || !data.senderPeerId || data.senderPeerId === selfPeerIdRef.current) return;
              setAudioRelayForced(true);
              return;
            } else if (data.type === 'ws-video-frame') {
              if (liveKitRoomRef.current || !data.senderPeerId || data.senderPeerId === selfPeerIdRef.current) return;
              setRemoteRelayFrame(data.frame);
              setRemoteIsVideoOn(data.isVideoOn !== false);
              if (data.senderName) setRemoteUserName(data.senderName);
              setRemoteUserConnected(true);
              return;
            } else if (data.type === 'ws-audio-chunk') {
              if (liveKitRoomRef.current || !data.senderPeerId || data.senderPeerId === selfPeerIdRef.current) return;
              const hasVerifiedWebRtcAudio =
                (iceStateRef.current === 'connected' || iceStateRef.current === 'completed') &&
                webrtcAudioFlowingRef.current &&
                Boolean(remoteStreamRef.current?.getAudioTracks().some((t) => t.readyState === 'live' && !t.muted));
              if (!hasVerifiedWebRtcAudio) {
                wsAudioPlayerRef.current?.playChunk(
                  data.senderPeerId,
                  data.pcm16,
                  data.sr || 16000,
                  false,
                  data.codec === 'adpcm' ? 'adpcm' : 'pcm16'
                );
              }
              return;
            }

            if (liveKitRoomRef.current) {
              return;
            }

            if (data.type === 'room-state' && Array.isArray(data.existingPeers) && data.existingPeers.length > 0) {
              const sfuActive = await sfuConnectPromise;
              if (sfuActive || liveKitRoomRef.current) return;
              // Never wait on camera/mic getUserMedia: exchange SDP & ICE immediately!
              const rtcConfig = await Promise.race([
                rtcConfigPromise,
                new Promise<typeof DEFAULT_FAST_RTC_CONFIG>((r) =>
                  setTimeout(() => r(DEFAULT_FAST_RTC_CONFIG), 200)
                ),
              ]);
              const target = data.existingPeers[0];
              if (target.peerId === selfPeerIdRef.current) return;
              remotePeerIdRef.current = target.peerId;
              remoteIsMicOnRef.current = target.isMicOn !== false;
              webrtcAudioFlowingRef.current = false;
              inboundAudioStatsRef.current = { bytes: 0, stalledChecks: 0 };
              setWebrtcAudioVerified(false);
              setRemoteUserName(target.baptismalName || target.userName);
              setRemoteIsVideoOn(target.isVideoOn !== false);
              const pc = createPC(rtcConfig, ws, target.peerId);
              const offer = await pc.createOffer();
              const profile = getAudioProfileForTier(networkTierRef.current);
              const tunedSdp = preferRobustOpusSdp(offer.sdp, {
                maxAverageBitrate: profile.opusMaxBitrate,
                ptime: profile.opusPtime,
                useDtx: profile.opusDtx,
              });
              const tunedOffer = tunedSdp ? { type: offer.type, sdp: tunedSdp } : offer;
              await pc.setLocalDescription(tunedOffer);
              ws.send(
                JSON.stringify({
                  type: 'webrtc-signal',
                  roomId,
                  targetPeerId: target.peerId,
                  signal: { sdp: tunedOffer },
                })
              );
            } else if (data.type === 'peer-joined' && data.peer) {
              if (liveKitRoomRef.current) return;
              if (data.peer.peerId === selfPeerIdRef.current) return;
              remotePeerIdRef.current = data.peer.peerId;
              remoteIsMicOnRef.current = data.peer.isMicOn !== false;
              webrtcAudioFlowingRef.current = false;
              inboundAudioStatsRef.current = { bytes: 0, stalledChecks: 0 };
              setWebrtcAudioVerified(false);
              setRemoteUserName(data.peer.baptismalName || data.peer.userName);
              setRemoteIsVideoOn(data.peer.isVideoOn !== false);
            } else if (data.type === 'peer-media-state' && data.peerId !== selfPeerIdRef.current) {
              if (data.isMicOn !== undefined) {
                remoteIsMicOnRef.current = Boolean(data.isMicOn);
              }
              setRemoteIsVideoOn(data.isVideoOn !== false);
              if (data.isVideoOn === false) {
                setRemoteRelayFrame(null);
              }
            } else if (data.type === 'webrtc-signal' && data.signal) {
              const sfuActive = await sfuConnectPromise;
              if (sfuActive || liveKitRoomRef.current) return;
              const rtcConfig = await Promise.race([
                rtcConfigPromise,
                new Promise<typeof DEFAULT_FAST_RTC_CONFIG>((r) =>
                  setTimeout(() => r(DEFAULT_FAST_RTC_CONFIG), 200)
                ),
              ]);
              if (data.senderPeerId === selfPeerIdRef.current) return;
              if (data.senderPeerId) {
                remotePeerIdRef.current = data.senderPeerId;
              }
              if (data.senderName) {
                setRemoteUserName(data.senderName);
              }

              let pc = pcRef.current;
              if (!pc || pc.signalingState === 'closed') {
                pc = createPC(rtcConfig, ws, data.senderPeerId || null);
              }

              const { signal } = data;
              if (signal.sdp) {
                const isOffer = signal.sdp.type === 'offer';
                const polite = selfPeerIdRef.current < (data.senderPeerId || '');
                if (isOffer && pc.signalingState !== 'stable') {
                  if (!polite) return;
                  await Promise.all([
                    pc.setLocalDescription({ type: 'rollback' }),
                    pc.setRemoteDescription(new RTCSessionDescription(signal.sdp)),
                  ]);
                } else {
                  await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
                }
                await flushIce(pc);
                if (isOffer) {
                  const answer = await pc.createAnswer();
                  const profile = getAudioProfileForTier(networkTierRef.current);
                  const tunedAnswerSdp = preferRobustOpusSdp(answer.sdp, {
                    maxAverageBitrate: profile.opusMaxBitrate,
                    ptime: profile.opusPtime,
                    useDtx: profile.opusDtx,
                  });
                  const tunedAnswer = tunedAnswerSdp ? { type: answer.type, sdp: tunedAnswerSdp } : answer;
                  await pc.setLocalDescription(tunedAnswer);
                  ws.send(
                    JSON.stringify({
                      type: 'webrtc-signal',
                      roomId,
                      targetPeerId: data.senderPeerId,
                      signal: { sdp: tunedAnswer },
                    })
                  );
                }
              } else if (signal.candidate) {
                if (pc.remoteDescription && pc.remoteDescription.type) {
                  await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
                } else {
                  iceCandidatesQueue.current.push(signal.candidate);
                }
              }
            } else if (data.type === 'peer-left') {
              setRemoteUserConnected(false);
              setRemoteUserName('');
              setRemoteRelayFrame(null);
              setRemoteVideoHasFrames(false);
              setRemoteIsVideoOn(true);
              setVideoRelayForced(false);
              setAudioRelayForced(false);
              webrtcAudioFlowingRef.current = false;
              inboundAudioStatsRef.current = { bytes: 0, stalledChecks: 0 };
              setIceState('waiting');
              remotePeerIdRef.current = null;
              remoteStreamRef.current = null;
              if (pcRef.current) {
                pcRef.current.close();
                pcRef.current = null;
              }
            }
          } catch (err) {
            console.warn('Secret room signaling error:', err);
          }
        };
      };

      connectSecretWs();

      return () => {
        if (reconnectTimer) clearTimeout(reconnectTimer);
        if (keepaliveTimer) clearInterval(keepaliveTimer);
      };
    };

    let cleanupWsTimers: (() => void) | undefined;
    bootSecretCall().then((fn) => {
      if (typeof fn === 'function') cleanupWsTimers = fn;
    });

    return () => {
      isCancelled = true;
      cleanupWsTimers?.();
      wsMediaSenderRef.current?.stop();
      wsMediaSenderRef.current = null;
      wsAudioPlayerRef.current?.dispose();
      wsAudioPlayerRef.current = null;
      if (liveKitRoomRef.current) {
        try {
          liveKitRoomRef.current.disconnect();
        } catch {}
        liveKitRoomRef.current = null;
      }
      setLiveKitActive(false);
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'leave-room' }));
        wsRef.current.close();
      }
      if (pcRef.current) {
        pcRef.current.close();
        pcRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
      try {
        micAnalyserSourceRef.current?.disconnect();
        analyserRef.current?.disconnect();
      } catch {}
      micAnalyserSourceRef.current = null;
      analyserRef.current = null;
      audioContextRef.current = null;
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, [isAuthenticated, roomId, user.id, user.fullName, user.baptismalName, user.role]);

  // Instant Dual-Path Audio Continuity in 1-on-1 Confession Room:
  // Start WS audio immediately when peer joins/connects and only settle after WebRTC RTP audio is verified
  useEffect(() => {
    if (!isAuthenticated || !wsConnected || !remoteUserConnected || liveKitRoomRef.current || liveKitActive) {
      setWsRelayActive(false);
      setVideoRelayForced(false);
      setAudioRelayForced(false);
      if (!remoteUserConnected) setWebrtcAudioVerified(false);
      return;
    }
    if ((iceState === 'connected' || iceState === 'completed') && webrtcAudioVerified) {
      const settleTimer = window.setTimeout(() => {
        setWsRelayActive(false);
      }, 900);
      return () => clearTimeout(settleTimer);
    }
    setWsRelayActive(true);
  }, [isAuthenticated, wsConnected, remoteUserConnected, iceState, liveKitActive, webrtcAudioVerified]);

  // Monitor decoded WebRTC video frames AND real audio RTP byte counters in Secret Room
  useEffect(() => {
    if (!isAuthenticated || !remoteUserConnected) return;

    const healthCheck = window.setInterval(() => {
      const vid = remoteVideoRef.current;
      const ready = Boolean(vid && vid.videoWidth > 0 && vid.videoHeight > 0);
      setRemoteVideoHasFrames(ready);
      if (vid && vid.paused && remoteStreamRef.current?.getVideoTracks().length) {
        vid.play().catch(() => {});
      }
      if (remoteAudioRef.current && remoteAudioRef.current.paused && remoteStreamRef.current?.getAudioTracks().length) {
        remoteAudioRef.current.play().then(() => setAudioBlocked(false)).catch(() => {});
      }
    }, 350);

    const lightPoll = window.setInterval(() => {
      if (lightMode !== 'auto') return;
      const remoteLuma = sampleElementBrightness(remoteVideoRef.current);
      if (remoteLuma !== null) setRemoteDetectedLight((prev) => classifyBrightness(remoteLuma, prev));
      const localLuma = sampleElementBrightness(localVideoRef.current);
      if (localLuma !== null) setLocalDetectedLight((prev) => classifyBrightness(localLuma, prev));
    }, 1100);

    const checkMediaStats = async () => {
      if (liveKitRoomRef.current || liveKitActiveRef.current || !wsConnected) return;
      const isConn = iceStateRef.current === 'connected' || iceStateRef.current === 'completed';
      if (!isConn) {
        setWebrtcAudioVerified(false);
        return;
      }

      if (
        !voiceOnlyModeRef.current &&
        !remoteVideoHasFramesRef.current &&
        remoteIsVideoOnRef.current &&
        wsRef.current?.readyState === WebSocket.OPEN &&
        remotePeerIdRef.current
      ) {
        wsRef.current.send(
          JSON.stringify({
            type: 'request-video-relay',
            roomId,
            targetPeerId: remotePeerIdRef.current,
          })
        );
      }

      if (pcRef.current) {
        let verifiedAudio = true;
        try {
          applyReceiverPlayoutHint(pcRef.current, networkTierRef.current);
          const qStats = await extractPcQualityStats(pcRef.current);
          if (qStats.rttMs !== null) {
            setLiveRttMs(qStats.rttMs);
          }
          const nextTier = classifyLiveNetworkTier({
            rttMs: qStats.rttMs,
            lossPct: qStats.lossPct,
            wsRttMs: wsRttMsRef.current,
          });
          if (nextTier !== networkTierRef.current) {
            setNetworkTier(nextTier);
            syncSecretConnectionsQoS(nextTier, voiceOnlyModeRef.current);
          }

          const hasUnmutedTrack = Boolean(
            remoteStreamRef.current?.getAudioTracks().some((t) => t.readyState === 'live' && !t.muted)
          );
          const prev = inboundAudioStatsRef.current;
          const wasFlowing = webrtcAudioFlowingRef.current;

          if (qStats.inboundAudioBytes > prev.bytes && hasUnmutedTrack) {
            webrtcAudioFlowingRef.current = true;
            inboundAudioStatsRef.current = { bytes: qStats.inboundAudioBytes, stalledChecks: 0 };
          } else {
            const nextStalls = prev.stalledChecks + 1;
            inboundAudioStatsRef.current = { bytes: qStats.inboundAudioBytes, stalledChecks: nextStalls };
            const confirmedBroken = qStats.inboundAudioBytes === 0 || !wasFlowing || nextStalls >= 2;
            if (remoteIsMicOnRef.current && confirmedBroken && wsRef.current?.readyState === WebSocket.OPEN && remotePeerIdRef.current) {
              verifiedAudio = false;
              webrtcAudioFlowingRef.current = false;
              wsRef.current.send(
                JSON.stringify({
                  type: 'request-audio-relay',
                  roomId,
                  targetPeerId: remotePeerIdRef.current,
                })
              );
            }
          }

          if (isMicOnRef.current) {
            if (!qStats.outboundAudioFound || qStats.outboundAudioPackets === 0) {
              verifiedAudio = false;
              setAudioRelayForced(true);
            }
          }

          if (isVideoOnRef.current && !voiceOnlyModeRef.current) {
            if (!qStats.outboundVideoFound || qStats.outboundVideoFrames === 0) {
              setVideoRelayForced(true);
            }
          }
        } catch {
          verifiedAudio = false;
        }
        setWebrtcAudioVerified(verifiedAudio);
      }
    };

    const initialStatsTimer = window.setTimeout(checkMediaStats, 300);
    const intervalStatsTimer = window.setInterval(checkMediaStats, 600);

    return () => {
      clearInterval(healthCheck);
      clearInterval(lightPoll);
      clearTimeout(initialStatsTimer);
      clearInterval(intervalStatsTimer);
    };
  }, [isAuthenticated, wsConnected, remoteUserConnected, roomId, liveKitActive, lightMode]);

  useEffect(() => {
    const needsSender =
      (wsRelayActive || videoRelayForced || audioRelayForced) &&
      wsConnected &&
      Boolean(roomId) &&
      !liveKitRoomRef.current &&
      !liveKitActive;
    if (!needsSender) {
      wsMediaSenderRef.current?.stop();
      wsMediaSenderRef.current = null;
      return;
    }
    const sender = new WsMediaSender({
      roomId,
      getWs: () => wsRef.current,
      getVideoElement: () => localVideoRef.current,
      getLocalStream: () => streamRef.current,
      isVideoEnabled: () => isVideoOnRef.current && !voiceOnlyModeRef.current,
      isMicEnabled: () => isMicOnRef.current,
      getNetworkTier: () => (voiceOnlyModeRef.current ? 'weak' : networkTierRef.current),
      isVoiceOnlyMode: () => voiceOnlyModeRef.current,
      shouldSendVideo: () =>
        !voiceOnlyModeRef.current &&
        !liveKitRoomRef.current &&
        !liveKitActiveRef.current &&
        isVideoOnRef.current &&
        (videoRelayForcedRef.current || (wsRelayActiveRef.current && !remoteVideoHasFramesRef.current)),
      shouldSendAudio: () =>
        !liveKitRoomRef.current &&
        !liveKitActiveRef.current &&
        (wsRelayActiveRef.current || audioRelayForcedRef.current) &&
        isMicOnRef.current,
    });
    wsMediaSenderRef.current = sender;
    sender.start();
    return () => {
      sender.stop();
      if (wsMediaSenderRef.current === sender) {
        wsMediaSenderRef.current = null;
      }
    };
  }, [wsRelayActive, videoRelayForced, audioRelayForced, wsConnected, roomId, liveKitActive]);

  const handleToggleVoiceOnlyMode = () => {
    unlockSecretAudio();
    const nextVoiceOnly = !voiceOnlyMode;
    setVoiceOnlyMode(nextVoiceOnly);
    voiceOnlyModeRef.current = nextVoiceOnly;

    const tracks = streamRef.current?.getVideoTracks() || [];
    if (nextVoiceOnly) {
      tracks.forEach((t) => {
        t.enabled = false;
      });
      if (liveKitRoomRef.current?.localParticipant?.videoTrackPublications) {
        liveKitRoomRef.current.localParticipant.videoTrackPublications.forEach((pub: any) => {
          pub.mute?.().catch(() => {});
        });
      }
      isVideoOnRef.current = false;
      setIsVideoOn(false);
    } else {
      tracks.forEach((t) => {
        t.enabled = true;
      });
      if (liveKitRoomRef.current?.localParticipant?.videoTrackPublications) {
        liveKitRoomRef.current.localParticipant.videoTrackPublications.forEach((pub: any) => {
          pub.unmute?.().catch(() => {});
        });
      }
      const hasCam = tracks.length > 0;
      isVideoOnRef.current = hasCam;
      setIsVideoOn(hasCam);
    }

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'room-media-state',
          isMicOn: isMicOnRef.current,
          isVideoOn: !nextVoiceOnly && tracks.length > 0,
        })
      );
    }
    syncSecretConnectionsQoS(networkTierRef.current, nextVoiceOnly);
  };

  const handleCycleLightMode = () => {
    const next: VideoLightMode = lightMode === 'auto' ? 'night' : lightMode === 'night' ? 'day' : 'auto';
    setLightMode(next);
    const track = streamRef.current?.getVideoTracks()[0];
    if (track) enhanceCameraTrackHardware(track, next);
  };

  const handleRequestSecretMedia = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMediaPermissionMsg('ካሜራ ለመክፈት HTTPS ደህንነቱ የተጠበቀ ግንኙነት ያስፈልጋል።');
      return;
    }
    setRequestingMedia(true);
    try {
      const hdAudio = getVoiceOptimizedAudioConstraints();
      const candidates: MediaStreamConstraints[] = [
        {
          video: {
            facingMode,
            width: { ideal: networkTierRef.current === 'weak' ? 426 : 1280, min: 240 },
            height: { ideal: networkTierRef.current === 'weak' ? 240 : 720, min: 180 },
            frameRate: { ideal: networkTierRef.current === 'weak' ? 15 : 30, max: 30 },
          },
          audio: hdAudio,
        },
        { video: { facingMode }, audio: hdAudio },
        { video: true, audio: true },
        { audio: hdAudio },
        { video: true },
      ];
      let stream: MediaStream | null = null;
      let lastErr: any = null;
      for (const c of candidates) {
        try {
          stream = await navigator.mediaDevices.getUserMedia(c);
          break;
        } catch (err) {
          lastErr = err;
        }
      }

      if (!stream) {
        if (lastErr?.name === 'NotAllowedError' || lastErr?.name === 'PermissionDeniedError') {
          setMediaPermissionMsg('የብራውዘር ካሜራ ፍቃድ ተከልክሏል። ከላይ 🔒 (Settings) ላይ Camera → Allow ያድርጉ።');
        } else {
          setMediaPermissionMsg('ካሜራ መክፈት አልተቻለም፤ ካሜራው በሌላ መተግበሪያ ክፍት አለመሆኑን ያረጋግጡ።');
        }
        return;
      }

      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = stream;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
        localVideoRef.current.play().catch(() => {});
      }
      const hasVideo = stream.getVideoTracks().length > 0;
      const hasAudio = stream.getAudioTracks().length > 0;
      isVideoOnRef.current = hasVideo;
      isMicOnRef.current = hasAudio;
      setIsVideoOn(hasVideo);
      setIsMicOn(hasAudio);
      setMediaPermissionMsg(null);
      if (hasVideo) {
        enhanceCameraTrackHardware(stream.getVideoTracks()[0], lightModeRef.current);
      }

      if (liveKitRoomRef.current) {
        const { Track } = await import('livekit-client');
        await Promise.all(
          stream.getTracks().map(async (t) => {
            if (t.kind === 'audio') {
              const existingAudioPub = liveKitRoomRef.current.localParticipant.getTrackPublication(Track.Source.Microphone);
              if (existingAudioPub?.track) {
                await existingAudioPub.track.replaceTrack(t, true).catch(() => {});
              } else {
                const pub = await liveKitRoomRef.current.localParticipant
                  .publishTrack(t, {
                    source: Track.Source.Microphone,
                    dtx: false,
                    red: true,
                    audioPreset: { maxBitrate: 40_000 },
                  })
                  .catch(() => null);
                if (pub?.track?.sender) applySecretSenderPriority(pub.track.sender, 'audio');
              }
            } else if (t.kind === 'video') {
              const existingCamPub = liveKitRoomRef.current.localParticipant.getTrackPublication(Track.Source.Camera);
              if (existingCamPub?.track) {
                await existingCamPub.track.replaceTrack(t, true).catch(() => {});
              } else {
                const pub = await liveKitRoomRef.current.localParticipant
                  .publishTrack(t, {
                    source: Track.Source.Camera,
                    simulcast: true,
                    videoEncoding: { maxBitrate: 900_000, maxFramerate: 30 },
                    degradationPreference: 'maintain-framerate',
                  })
                  .catch(() => null);
                if (pub?.track?.sender) applySecretSenderPriority(pub.track.sender, 'video');
              }
            }
          })
        );
      } else {
        if (pcRef.current) {
          for (const track of stream.getTracks()) {
            const matchingTransceiver = pcRef.current.getTransceivers().find(
              (tr) => tr.sender?.track?.kind === track.kind || tr.receiver?.track?.kind === track.kind
            );
            if (matchingTransceiver) {
              try {
                matchingTransceiver.direction = 'sendrecv';
                await matchingTransceiver.sender.replaceTrack(track);
              } catch {}
            } else {
              pcRef.current.addTrack(track, stream);
            }
          }
          if (pcRef.current.signalingState === 'stable') {
            try {
              const offer = await pcRef.current.createOffer();
              const profile = getAudioProfileForTier(networkTierRef.current);
              const tunedSdp = preferRobustOpusSdp(offer.sdp, {
                maxAverageBitrate: profile.opusMaxBitrate,
                ptime: profile.opusPtime,
                useDtx: profile.opusDtx,
              });
              const tunedOffer = tunedSdp ? { type: offer.type, sdp: tunedSdp } : offer;
              await pcRef.current.setLocalDescription(tunedOffer);
              if (wsRef.current?.readyState === WebSocket.OPEN) {
                wsRef.current.send(
                  JSON.stringify({
                    type: 'webrtc-signal',
                    roomId,
                    targetPeerId: remotePeerIdRef.current,
                    signal: { sdp: tunedOffer },
                  })
                );
              }
            } catch {}
          } else {
            pendingRenegotiationRef.current = true;
          }
        }
        wsMediaSenderRef.current?.ensureAudioCapture();
      }

      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'room-media-state',
            isMicOn: hasAudio,
            isVideoOn: hasVideo,
          })
        );
      }
      unlockSecretAudio();
    } finally {
      setRequestingMedia(false);
    }
  };

  // Toggle Video Track (auto-requests camera permission if none active)
  const handleToggleVideo = async () => {
    unlockSecretAudio();
    const tracks = streamRef.current?.getVideoTracks() || [];
    if (tracks.length === 0) {
      await handleRequestSecretMedia();
      return;
    }
    const newState = !isVideoOn;
    isVideoOnRef.current = newState;
    setIsVideoOn(newState);
    tracks.forEach((track) => {
      track.enabled = newState;
    });
    if (liveKitRoomRef.current?.localParticipant?.videoTrackPublications) {
      liveKitRoomRef.current.localParticipant.videoTrackPublications.forEach((pub: any) => {
        if (newState) pub.unmute?.().catch(() => {});
        else pub.mute?.().catch(() => {});
      });
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'room-media-state',
          isMicOn: isMicOnRef.current,
          isVideoOn: newState,
        })
      );
    }
  };

  // Toggle Audio Track
  const handleToggleMic = async () => {
    unlockSecretAudio();
    const tracks = streamRef.current?.getAudioTracks() || [];
    if (tracks.length === 0) {
      await handleRequestSecretMedia();
      return;
    }
    const newState = !isMicOn;
    isMicOnRef.current = newState;
    setIsMicOn(newState);
    tracks.forEach((track) => {
      track.enabled = newState;
    });
    if (liveKitRoomRef.current?.localParticipant?.audioTrackPublications) {
      liveKitRoomRef.current.localParticipant.audioTrackPublications.forEach((pub: any) => {
        if (newState) pub.unmute?.().catch(() => {});
        else pub.mute?.().catch(() => {});
      });
    }
    if (!newState) {
      if (micMeterBarRef.current) micMeterBarRef.current.style.width = '0%';
      if (micMeterTextRef.current) micMeterTextRef.current.textContent = '0%';
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'room-media-state',
          isMicOn: newState,
          isVideoOn: isVideoOnRef.current,
        })
      );
    }
  };

  // Seamless camera flip without tearing down call
  const handleSwitchCamera = async () => {
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    try {
      const newCamStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: nextFacing,
          width: { ideal: 1280, min: 320 },
          height: { ideal: 720, min: 180 },
          frameRate: { ideal: 30, max: 30 },
        },
      });
      const newTrack = newCamStream.getVideoTracks()[0];
      const oldTrack = streamRef.current?.getVideoTracks()[0];
      if (streamRef.current && newTrack) {
        enhanceCameraTrackHardware(newTrack, lightModeRef.current);
        if (oldTrack) {
          streamRef.current.removeTrack(oldTrack);
          oldTrack.stop();
        }
        streamRef.current.addTrack(newTrack);
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = streamRef.current;
        }
        if (liveKitRoomRef.current) {
          const { Track } = await import('livekit-client');
          const existingCamPub = liveKitRoomRef.current.localParticipant.getTrackPublication(Track.Source.Camera);
          if (existingCamPub?.track) {
            await existingCamPub.track.replaceTrack(newTrack, true).catch(() => {});
            if (existingCamPub.track.sender) applySecretSenderPriority(existingCamPub.track.sender, 'video');
          }
        }
        const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) {
          sender.replaceTrack(newTrack).catch(() => {});
        }
        setFacingMode(nextFacing);
      }
    } catch {
      alert('ካሜራ መቀየር አልተቻለም።');
    }
  };

  const handleToggleFullscreen = async () => {
    const next = !isVideoFullscreen;
    setIsVideoFullscreen(next);
    const el = videoBoxRef.current;
    try {
      if (next && el?.requestFullscreen) {
        await el.requestFullscreen();
      } else if (!next && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Fixed CSS full-viewport fallback handles iOS Safari gracefully
    }
  };

  const handleUnlockRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    prewarmAudioPlayback();
    setErrorMsg('');
    try {
      const result = await verifySecretRoomPasscode(passcode);
      if (result.authorized && result.roomId) {
        setRoomId(result.roomId);
        setIsAuthenticated(true);
        playChurchBell();
      } else {
        setErrorMsg(result.error || 'የተሳሳተ የሚስጥር ቁጥር! ቢያንስ 3 አሃዝ የጋራ ሚስጥር ኮድ ያስገቡ።');
      }
    } catch {
      setErrorMsg('ከሰርቨር ጋር መገናኘት አልተቻለም።');
    }
  };

  const handleGrantAbsolution = () => {
    setIsBlessed(true);
    playChurchBell();
    speakBlessingPrayer(
      `በስመ አብ ወወልድ ወመንፈስ ቅዱስ አሐዱ አምላክ አሜን። ልጄ ${user.baptismalName || ''}፣ እግዚአብሔር አምላክ ኃጢአትህን ይደምስስልህ። በሰላም ሂድ፤ በረከቱ ይደርብህ!`
    );

    try {
      confetti({
        particleCount: 140,
        spread: 85,
        origin: { y: 0.6 },
        colors: ['#FFE885', '#D4AF37', '#800020', '#FFFFFF', '#10B981'],
      });
    } catch {}

    if (bookings.length > 0) {
      onCompleteConfession(bookings[0].id);
    }
  };

  const handleBurnConfessionNotes = () => {
    setConfessionNotes('');
    alert('የተናዘዙት ማስታወሻ በእሳት እንደተቃጠለ በንስሐ አባትዎ ፊት ተሰርዟል፤ በምስጢር ተደምስሷል!');
  };

  // Locked Gate Screen
  if (!isAuthenticated) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-12">
        <div className="p-8 sm:p-12 rounded-3xl bg-gradient-to-b from-stone-900 via-stone-950 to-black border-2 border-red-900/50 shadow-2xl text-center space-y-6 relative overflow-hidden">
          
          <div className="absolute top-0 left-1/2 -translate-x-1/2 w-96 h-96 bg-red-950/30 rounded-full blur-3xl pointer-events-none" />

          <div className="w-20 h-20 mx-auto rounded-2xl bg-gradient-to-br from-red-950 to-stone-900 border-2 border-amber-600/60 flex items-center justify-center text-amber-400 shadow-xl">
            <Lock className="w-10 h-10" />
          </div>

          <div className="space-y-2">
            <h2 className="text-2xl sm:text-3xl font-heading font-bold text-amber-100">
              የንስሐ አባትና ልጅ ብቻ የሚስጥር ቤት
            </h2>
          </div>

          <div className="p-4 rounded-xl bg-stone-950/80 border border-amber-900/40 text-xs text-amber-200/90 max-w-md mx-auto space-y-1">
            <div className="flex items-center justify-center gap-1.5 font-semibold text-amber-300">
              <Shield className="w-4 h-4 text-emerald-400" />
              <span>የቀኖና እና የመጽሐፈ ንስሐ ጥብቅ ሚስጥር (WebRTC P2P Encrypted)</span>
            </div>
          </div>

          <form onSubmit={handleUnlockRoom} className="max-w-xs mx-auto space-y-4 pt-2">
            <div className="relative">
              <KeyRound className="w-5 h-5 absolute left-3.5 top-1/2 -translate-y-1/2 text-amber-400" />
              <input
                type="password"
                maxLength={8}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="የጋራ የሚስጥር ቁጥርዎን ያስገቡ"
                className="w-full bg-stone-900 border border-amber-700/60 rounded-xl pl-11 pr-4 py-3 text-center text-lg font-mono tracking-widest text-amber-200 placeholder-stone-500 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>

            {errorMsg && (
              <p className="text-xs text-red-400 bg-red-950/40 p-2 rounded-lg border border-red-800/40">
                {errorMsg}
              </p>
            )}

            <button
              type="submit"
              className="w-full py-3.5 rounded-xl bg-gradient-to-r from-red-900 via-amber-900 to-red-900 border border-amber-500/50 text-white font-bold text-sm hover:from-red-800 hover:to-amber-800 shadow-xl transition-all hover:scale-[1.01]"
            >
              በበረከት ወደ ሚስጥር ቤቱ ግባ
            </button>
          </form>

        </div>
      </div>
    );
  }

  // Active Inside Sanctuary Screen
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <VideoEnhancerFilters />
      
      {/* Top Security Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3.5 sm:p-4 rounded-xl bg-stone-950 border border-red-900/40">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-lg bg-red-950/80 text-red-400 shrink-0">
            <Shield className="w-5 h-5 text-emerald-400" />
          </div>
          <h3 className="text-sm font-bold font-heading text-amber-200 truncate">
            የንስሐ ሚስጥር ቤት — የቀሲስ ሄኖክ እና የ{user.baptismalName} 1-ለ-1 ቪዲዮ
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Real Audio Volume Visualizer Meter */}
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-stone-900 border border-stone-800 text-xs shrink-0">
            <Volume2 className="w-3.5 h-3.5 text-amber-400" />
            <div className="w-14 h-2 bg-stone-950 rounded-full overflow-hidden">
              <div
                ref={micMeterBarRef}
                className="h-full bg-emerald-400 transition-all duration-75"
                style={{ width: '0%' }}
              />
            </div>
            <span ref={micMeterTextRef} className="font-mono text-stone-300 text-xs">0%</span>
          </div>

          {/* Real Peer-to-Peer Connection Status */}
          <span className={`px-2.5 py-1.5 rounded-lg border text-xs flex items-center gap-1.5 ${
            remoteUserConnected
              ? 'bg-emerald-950/80 border-emerald-500 text-emerald-200'
              : 'bg-amber-950/60 border-amber-700/50 text-amber-200'
          }`}>
            <span className={`w-2 h-2 rounded-full shrink-0 ${remoteUserConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
            <span>
              {remoteUserConnected
                ? `ቀጥታ ከ${remoteUserName} ጋር ተገናኝቷል`
                : 'ሌላኛውን ሰው በመጠባበቅ ላይ...'}
            </span>
          </span>

          <button
            onClick={() => {
              wsMediaSenderRef.current?.stop();
              wsMediaSenderRef.current = null;
              if (liveKitRoomRef.current) {
                try {
                  liveKitRoomRef.current.disconnect();
                } catch {}
                liveKitRoomRef.current = null;
              }
              setLiveKitActive(false);
              if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop());
              if (pcRef.current) pcRef.current.close();
              if (wsRef.current) wsRef.current.close();
              setIsAuthenticated(false);
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-950/80 border border-red-700/70 text-red-200 text-xs hover:bg-red-900 transition shrink-0"
          >
            <PhoneOff className="w-3.5 h-3.5" />
            <span>ከቤቱ ውጣ</span>
          </button>
        </div>
      </div>

      {/* Video & Ritual Workspace Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* Left: Unobstructed 1-on-1 Real HD Video Interface */}
        <div className="lg:col-span-7 space-y-3">
          
          <div
            ref={videoBoxRef}
            className={`overflow-hidden bg-black border-2 border-amber-700/50 shadow-2xl ${
              isVideoFullscreen
                ? 'fixed inset-0 z-50 h-screen w-screen rounded-none'
                : 'relative rounded-2xl h-[460px] sm:h-[580px]'
            }`}
          >
            {/* Dedicated remote audio element so audio never stops even when video swaps or camera hides */}
            <audio ref={remoteAudioRef} autoPlay playsInline />

            {/* Remote Video Layer (never display:none, uses opacity-0 so video stream never freezes) */}
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              muted
              onLoadedMetadata={() => {
                remoteVideoRef.current?.play().catch(() => {});
                setRemoteVideoHasFrames(
                  Boolean(remoteVideoRef.current && remoteVideoRef.current.videoWidth > 0)
                );
              }}
              onLoadedData={() =>
                setRemoteVideoHasFrames(
                  Boolean(remoteVideoRef.current && remoteVideoRef.current.videoWidth > 0)
                )
              }
              onCanPlay={() =>
                setRemoteVideoHasFrames(
                  Boolean(remoteVideoRef.current && remoteVideoRef.current.videoWidth > 0)
                )
              }
              onPlaying={() => {
                setRemoteVideoHasFrames(
                  Boolean(remoteVideoRef.current && remoteVideoRef.current.videoWidth > 0)
                );
                if (lightMode === 'auto') {
                  const luma = sampleElementBrightness(remoteVideoRef.current);
                  if (luma !== null) setRemoteDetectedLight((prev) => classifyBrightness(luma, prev));
                }
              }}
              onResize={() =>
                setRemoteVideoHasFrames(
                  Boolean(remoteVideoRef.current && remoteVideoRef.current.videoWidth > 0)
                )
              }
              onClick={() => {
                if (remoteUserConnected && swapVideoFeed) setSwapVideoFeed(false);
              }}
              style={{ filter: resolveVideoFilterCss(lightMode, remoteDetectedLight) }}
              className={`object-cover transition-opacity duration-75 ${
                !remoteUserConnected || !remoteVideoHasFrames
                  ? 'opacity-0 pointer-events-none absolute inset-0 w-full h-full'
                  : swapVideoFeed
                  ? 'absolute bottom-3 right-3 w-32 sm:w-44 h-44 sm:h-52 rounded-2xl border-2 border-amber-400 shadow-2xl z-20 cursor-pointer'
                  : 'w-full h-full block'
              }`}
            />

            {/* 4G/CGNAT WebSocket Live Relay Fallback Video Image */}
            {remoteUserConnected && !remoteVideoHasFrames && remoteRelayFrame && (
              <img
                src={remoteRelayFrame}
                alt={remoteUserName || 'ተሳታፊ'}
                onClick={() => {
                  if (swapVideoFeed) setSwapVideoFeed(false);
                }}
                style={{ filter: resolveVideoFilterCss(lightMode, remoteDetectedLight) }}
                className={`object-cover ${
                  swapVideoFeed
                    ? 'absolute bottom-3 right-3 w-32 sm:w-44 h-44 sm:h-52 rounded-2xl border-2 border-amber-400 shadow-2xl z-20 cursor-pointer'
                    : 'w-full h-full block'
                }`}
              />
            )}

            {/* Honest Remote Placeholder while connecting or when remote camera is off */}
            {remoteUserConnected && !remoteVideoHasFrames && !remoteRelayFrame && !swapVideoFeed && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-stone-950/95 text-stone-200 p-6 text-center space-y-2">
                <div className="w-16 h-16 rounded-full bg-amber-950 border-2 border-amber-500/60 flex items-center justify-center text-2xl font-extrabold text-amber-200">
                  {(remoteUserName || 'ተ').charAt(0)}
                </div>
                <p className="text-base font-extrabold text-amber-200">{remoteUserName || 'ተሳታፊ'}</p>
                <p className="text-xs text-stone-300 max-w-xs">
                  {remoteIsVideoOn
                    ? 'የቪዲዮ ምስል ከሌላኛው ስልክ በመቀበል ላይ...'
                    : 'ሌላኛው ተሳታፊ ካሜራውን ዘግቷል (ድምፅ ክፍት ነው)'}
                </p>
              </div>
            )}

            {audioBlocked && remoteUserConnected && (
              <button
                type="button"
                onClick={unlockSecretAudio}
                className="absolute top-14 left-1/2 -translate-x-1/2 z-30 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 border border-emerald-300 text-white text-xs font-extrabold flex items-center gap-2 shadow-2xl animate-pulse"
              >
                <Volume2 className="w-4 h-4" />
                <span>ድምፅ ለመስማት ይንኩ (Unmute)</span>
              </button>
            )}

            {/* Self Video Layer (Full clear main view while waiting OR when swapped; generous unobstructed PiP when remote is main) */}
            {isVideoOn ? (
              <video
                ref={localVideoRef}
                autoPlay
                playsInline
                muted
                onPlaying={() => {
                  if (lightMode === 'auto') {
                    const luma = sampleElementBrightness(localVideoRef.current);
                    if (luma !== null) setLocalDetectedLight((prev) => classifyBrightness(luma, prev));
                  }
                }}
                onClick={() => {
                  if (remoteUserConnected && !swapVideoFeed) setSwapVideoFeed(true);
                }}
                style={{ filter: resolveVideoFilterCss(lightMode, localDetectedLight) }}
                className={`object-cover mirror ${
                  !remoteUserConnected || swapVideoFeed
                    ? 'w-full h-full block'
                    : 'absolute bottom-3 right-3 w-32 sm:w-44 h-44 sm:h-52 rounded-2xl border-2 border-amber-400/90 shadow-2xl z-20 cursor-pointer'
                }`}
              />
            ) : !remoteUserConnected ? (
              <div className="relative w-full h-full">
                <img
                  src={sacredSanctuaryImg}
                  alt="የንስሐ ሚስጥር ቤት"
                  decoding="async"
                  className="w-full h-full object-cover filter brightness-50"
                />
                <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center space-y-3">
                  <Lock className="w-10 h-10 text-amber-400" />
                  <p className="text-sm font-heading font-bold text-amber-100">
                    የንስሐ ሚስጥር ቤት ክፍት ነው
                  </p>
                  <button
                    type="button"
                    onClick={handleToggleVideo}
                    disabled={requestingMedia}
                    className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 border border-emerald-400 text-white text-xs font-extrabold inline-flex items-center gap-2 shadow-lg transition"
                  >
                    <Video className="w-4 h-4" />
                    <span>{requestingMedia ? 'በመክፈት ላይ...' : 'ካሜራ ክፈት / ፍቀድ'}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="absolute bottom-3 right-3 w-32 sm:w-44 h-44 sm:h-52 rounded-2xl border-2 border-amber-400/70 bg-stone-950/95 z-20 flex flex-col items-center justify-center p-3 text-center gap-2 shadow-2xl">
                <VideoOff className="w-6 h-6 text-red-400" />
                <button
                  type="button"
                  onClick={handleToggleVideo}
                  disabled={requestingMedia}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold transition"
                >
                  {requestingMedia ? 'በመክፈት ላይ...' : 'ካሜራ ፍቀድ'}
                </button>
              </div>
            )}

            {/* Main View Top-Left Live Badge */}
            <div className="absolute top-3 left-3 bg-stone-950/85 backdrop-blur-sm px-3 py-1.5 rounded-lg border border-amber-700/50 text-xs font-bold text-amber-200 flex items-center gap-1.5 z-10">
              <span className={`w-2 h-2 rounded-full ${remoteUserConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400 animate-pulse'}`} />
              <span>
                {!remoteUserConnected
                  ? `${user.baptismalName || user.fullName} (ካሜራዎ ዝግጁ ነው · በመጠባበቅ ላይ)`
                  : swapVideoFeed
                  ? `${user.baptismalName || user.fullName} (እኔ)`
                  : `${remoteUserName} (በቀጥታ HD ቪዲዮ)`}
              </span>
            </div>

            {/* Fullscreen & Swap Controls Top-Right */}
            <div className="absolute top-3 right-3 z-20 flex items-center gap-1.5">
              {remoteUserConnected && (
                <button
                  type="button"
                  onClick={() => setSwapVideoFeed((v) => !v)}
                  className="px-2.5 py-2 rounded-lg bg-stone-950/85 hover:bg-amber-900 border border-amber-600/50 text-amber-200 transition text-xs font-bold"
                  title="ዋናውንና የራስዎን ቪዲዮ አቀያይር"
                >
                  አቀያይር
                </button>
              )}
              <button
                type="button"
                onClick={handleToggleFullscreen}
                className="p-2 rounded-lg bg-stone-950/85 hover:bg-amber-900 border border-amber-600/50 text-amber-200 transition flex items-center gap-1.5 text-xs font-bold"
                title={isVideoFullscreen ? 'ሙሉ ስክሪን ዝጋ' : 'ሙሉ ስክሪን ክፈት'}
              >
                {isVideoFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                <span className="hidden sm:inline">{isVideoFullscreen ? 'መደበኛ' : 'ሙሉ ስክሪን'}</span>
              </button>
            </div>

            {/* PiP Corner Name Pill (only when remote connected and inset visible) */}
            {remoteUserConnected && isVideoOn && (
              <div className="absolute bottom-4 right-4 z-30 bg-stone-950/85 px-2.5 py-0.5 rounded-md border border-amber-700/40 text-[10px] text-amber-200 pointer-events-none">
                {swapVideoFeed ? remoteUserName : `${user.baptismalName || user.fullName} (እኔ)`}
              </div>
            )}

            {/* Radiant Blessing Overlay when Priest Absolves */}
            {isBlessed && (
              <div className="absolute inset-0 bg-amber-500/20 backdrop-blur-[2px] flex flex-col items-center justify-center p-6 text-center animate-fade-in z-20">
                <div className="w-24 h-24 rounded-full bg-amber-400/25 border-2 border-amber-300 flex items-center justify-center text-amber-200 glow-gold mb-3">
                  <Sparkles className="w-12 h-12" />
                </div>
                <h4 className="text-2xl font-heading font-bold text-amber-100">
                  "እግዚአብሔር ይፍታህ፤ ኃጢአትህን ይደምስስልህ!"
                </h4>
              </div>
            )}

            {mediaPermissionMsg && (
              <div className="absolute top-14 left-3 right-3 z-20 p-2.5 rounded-xl bg-amber-950/90 border border-amber-500/70 text-xs text-amber-100 font-bold flex flex-wrap items-center justify-between gap-2 shadow-xl">
                <span>{mediaPermissionMsg}</span>
                <button
                  type="button"
                  onClick={handleRequestSecretMedia}
                  disabled={requestingMedia}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold"
                >
                  {requestingMedia ? 'በመክፈት ላይ...' : 'ካሜራና ማይክ ፍቀድ'}
                </button>
              </div>
            )}
          </div>

          {/* Clean Controls Bar Placed Below the Video Frame (Zero Face Overlap!) */}
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-2xl bg-stone-950 border border-amber-900/40 shadow-lg">
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={handleToggleMic}
                className={`p-2.5 rounded-xl border transition flex items-center gap-1.5 text-xs ${
                  isMicOn ? 'bg-emerald-950 border-emerald-600 text-emerald-300' : 'bg-red-950 border-red-700 text-red-300'
                }`}
                title={isMicOn ? 'ማይክ ክፍት ነው' : 'ማይክ ዝጋ'}
              >
                {isMicOn ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
                <span className="hidden sm:inline">{isMicOn ? 'ማይክ ክፍት' : 'ማይክ ዝግ'}</span>
              </button>

              <button
                onClick={handleToggleVideo}
                className={`p-2.5 rounded-xl border transition flex items-center gap-1.5 text-xs ${
                  isVideoOn ? 'bg-stone-900 border-stone-700 text-stone-200' : 'bg-red-950 border-red-700 text-red-300'
                }`}
                title={isVideoOn ? 'ካሜራ ክፍት ነው' : 'ካሜራ ዝጋ'}
              >
                {isVideoOn ? <Video className="w-4 h-4 text-emerald-400" /> : <VideoOff className="w-4 h-4" />}
                <span className="hidden sm:inline">{isVideoOn ? 'ካሜራ ክፍት' : 'ካሜራ ዝግ'}</span>
              </button>

              <button
                onClick={handleSwitchCamera}
                className="p-2.5 rounded-xl bg-stone-900 border border-stone-700 text-stone-300 hover:text-amber-200 transition"
                title="ካሜራ ቀይር (Flip Camera)"
              >
                <RefreshCw className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={handleCycleLightMode}
                title="የቀንና የሌሊት የቪዲዮ ብርሃን ማሻሻያ"
                className={`px-2.5 py-2 rounded-xl border text-xs font-bold transition flex items-center gap-1.5 ${
                  lightMode === 'night' || (lightMode === 'auto' && localDetectedLight === 'dark')
                    ? 'bg-indigo-950/80 border-indigo-400/60 text-indigo-200'
                    : lightMode === 'day'
                    ? 'bg-amber-950/80 border-amber-400/60 text-amber-200'
                    : 'bg-emerald-950/70 border-emerald-600/60 text-emerald-200'
                }`}
              >
                {lightMode === 'night' ? (
                  <Moon className="w-3.5 h-3.5 text-indigo-300" />
                ) : lightMode === 'day' ? (
                  <Sun className="w-3.5 h-3.5 text-amber-300" />
                ) : (
                  <Eye className="w-3.5 h-3.5 text-emerald-300" />
                )}
                <span className="hidden sm:inline">
                  {lightMode === 'night' ? 'የሌሊት ብርሃን+' : lightMode === 'day' ? 'የቀን HD' : 'ቀን/ሌሊት Auto'}
                </span>
              </button>

              <button
                type="button"
                onClick={handleToggleVoiceOnlyMode}
                title="በጣም ደካማ ኔትወርክ ላይ ቪዲዮን በማቆም ድምፅ ብቻ በፍጥነት እንዲደርስ ያደርጋል"
                className={`px-2.5 py-2 rounded-xl border text-xs font-extrabold transition flex items-center gap-1.5 ${
                  voiceOnlyMode
                    ? 'bg-emerald-600 border-emerald-400 text-stone-950 shadow'
                    : networkTier === 'weak'
                    ? 'bg-amber-950/80 border-amber-500 text-amber-200'
                    : 'bg-stone-900 border-stone-700 text-stone-200 hover:border-emerald-500/60'
                }`}
              >
                <Zap className={`w-3.5 h-3.5 ${voiceOnlyMode ? 'text-stone-950' : networkTier === 'weak' ? 'text-amber-400' : 'text-emerald-400'}`} />
                <span>{voiceOnlyMode ? 'ድምፅ ብቻ' : 'ደካማ ኔት'}</span>
                {liveRttMs !== null && (
                  <span className="font-mono text-[10px] opacity-85">{liveRttMs}ms</span>
                )}
              </button>

              <button
                onClick={() => {
                  speakBlessingPrayer('በእግዚአብሔር ስም ሰላም ለእናንተ ይሁን። ልጄ ኃጢአትህን ያለመደበቅ ተናዘዝ፤ እግዚአብሔር መሐሪና ይቅር ባይ ነው።');
                }}
                className="px-3 py-2 rounded-xl bg-stone-900 border border-stone-700 text-xs text-amber-300 hover:bg-stone-800 transition flex items-center gap-1.5"
              >
                <Volume2 className="w-3.5 h-3.5 text-amber-400" />
                <span>ቀሲሱን አድምጥ</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5 text-xs text-stone-300">
              <Flame className="w-4 h-4 text-amber-400 animate-candle" />
              <span className="hidden sm:inline">የንስሐ ጧፍ በርቷል</span>
            </div>
          </div>

        </div>

        {/* Right: Canonical Confession Ritual Step-by-Step */}
        <div className="lg:col-span-5 flex flex-col h-[520px] rounded-2xl bg-stone-900/60 border border-amber-900/40 p-5 space-y-4 overflow-y-auto">
          
          <div className="border-b border-stone-800 pb-3">
            <h3 className="text-base font-semibold font-heading text-amber-200">
              የንስሐ አቀባበልና ሥርዓት (4ቱ ደረጃዎች)
            </h3>
          </div>

          {/* Stepper Tabs */}
          <div className="grid grid-cols-4 gap-1.5 p-1 bg-stone-950 rounded-xl border border-stone-800">
            {[
              { num: 1, label: 'ጸሎት' },
              { num: 2, label: 'መናዘዝ' },
              { num: 3, label: 'ቀኖና' },
              { num: 4, label: 'ፍትሐት' },
            ].map((s) => (
              <button
                key={s.num}
                onClick={() => setActiveStep(s.num as any)}
                className={`py-1.5 rounded-lg text-xs font-medium transition ${
                  activeStep === s.num
                    ? 'bg-amber-900/70 text-amber-200 font-bold border border-amber-600/50'
                    : 'text-stone-400 hover:text-stone-200'
                }`}
              >
                {s.num}. {s.label}
              </button>
            ))}
          </div>

          {/* Step 1: ጸሎተ ንስሐ */}
          {activeStep === 1 && (
            <div className="space-y-3 animate-fade-in">
              <div className="p-3.5 rounded-xl bg-stone-950/80 border border-stone-800 text-xs space-y-2">
                <p className="font-semibold text-amber-300">ደረጃ ፩ (1)፡ የንስሐ መጀመሪያ ጸሎት</p>
                <p className="text-stone-300 leading-relaxed font-serif">
                  "አቤቱ አምላኬ ሆይ፥ በሰማይና በምድር ፊት በደልሁ፤ በፊትህም ክፉ ሥራን አደረግሁ። እንደ ምሕረትህ ብዛት ይቅር በለኝ፤ በደሌንም አታስብብኝ። 
                  በካህኑ በቀሲስ ሄኖክ ፊት ኃጢአቴን እናዘዛለሁ፤ ይቅርታህን እሻለሁ።"
                </p>
              </div>
              <button
                onClick={() => setActiveStep(2)}
                className="w-full py-2.5 rounded-xl bg-amber-900/60 hover:bg-amber-900 border border-amber-600/50 text-amber-200 text-xs font-semibold transition"
              >
                ወደ መናዘዝ ሂድ — ደረጃ ፪ (2) →
              </button>
            </div>
          )}

          {/* Step 2: ኃጢአትን መናዘዝ */}
          {activeStep === 2 && (
            <div className="space-y-3 animate-fade-in flex-1 flex flex-col">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-amber-300">ደረጃ ፪ (2)፡ ኃጢአትን መናዘዝ</span>
                <span className="text-[10px] text-red-400">ሳይቀመጥ የሚቃጠል</span>
              </div>
              <textarea
                value={confessionNotes}
                onChange={(e) => setConfessionNotes(e.target.value)}
                placeholder="ኃጢአትህን እዚህ በግልጽ ጻፍ (የልብህን ሸክም እዚህ አውርደው)..."
                rows={5}
                className="w-full bg-stone-950 border border-stone-700 rounded-xl p-3 text-xs text-stone-100 placeholder-stone-600 focus:outline-none focus:border-amber-500"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleBurnConfessionNotes}
                  className="flex-1 py-2 rounded-xl bg-red-950/60 hover:bg-red-900 border border-red-800 text-red-200 text-xs transition"
                >
                  ማስታወሻውን አቃጥል (ደምስስ)
                </button>
                <button
                  type="button"
                  onClick={() => setActiveStep(3)}
                  className="flex-1 py-2 rounded-xl bg-amber-900/60 hover:bg-amber-900 border border-amber-600 text-amber-200 text-xs transition"
                >
                  ቀኖና ተቀበል — ደረጃ ፫ (3) →
                </button>
              </div>
            </div>
          )}

          {/* Step 3: ቀኖና መቀበል */}
          {activeStep === 3 && (
            <div className="space-y-3 animate-fade-in">
              <div className="p-3.5 rounded-xl bg-stone-950/80 border border-stone-800 text-xs space-y-2">
                <p className="font-semibold text-amber-300">ደረጃ ፫ (3)፡ ከአባታችን የተሰጠ ቀኖና</p>
                <div className="p-2.5 rounded-lg bg-stone-900 border border-amber-900/40 text-amber-200 font-medium">
                  {penancePrescription}
                </div>
                <input
                  type="text"
                  value={penancePrescription}
                  onChange={(e) => setPenancePrescription(e.target.value)}
                  placeholder="ቀኖናውን ማስተካከል ከፈለጉ..."
                  className="w-full bg-stone-900 border border-stone-700 rounded-lg px-2.5 py-1.5 text-xs text-stone-200"
                />
              </div>
              <button
                onClick={() => setActiveStep(4)}
                className="w-full py-2.5 rounded-xl bg-amber-900/60 hover:bg-amber-900 border border-amber-600/50 text-amber-200 text-xs font-semibold transition"
              >
                ወደ ፍትሐትና ቡራኬ ሂድ — ደረጃ ፬ (4) →
              </button>
            </div>
          )}

          {/* Step 4: ፍትሐት እና የመስቀል ቡራኬ */}
          {activeStep === 4 && (
            <div className="space-y-4 animate-fade-in text-center p-3 rounded-xl bg-stone-950/80 border border-amber-800/40">
              <div className="w-14 h-14 mx-auto rounded-full bg-amber-950/80 border border-amber-500 flex items-center justify-center text-amber-300 glow-gold">
                <Sparkles className="w-7 h-7" />
              </div>
              <div>
                <h4 className="text-base font-heading font-bold text-amber-200">ደረጃ ፬ (4)፡ የፍትሐት ጸሎትና የመስቀል ቡራኬ</h4>
              </div>

              <button
                onClick={handleGrantAbsolution}
                className="w-full py-3.5 rounded-xl bg-gradient-to-r from-emerald-900 via-amber-900 to-emerald-900 border border-amber-400 text-white font-bold text-xs shadow-lg hover:scale-[1.02] transition-all flex items-center justify-center gap-2"
              >
                <Sparkles className="w-4 h-4 text-amber-300" />
                <span>{isBlessed ? 'ቡራኬውን ተቀብለዋል (እግዚአብሔር ይፍታህ!)' : 'የመስቀል ቡራኬና የፍትሐት ጸሎት ተቀበል'}</span>
              </button>

              {isBlessed && (
                <div className="p-2.5 rounded-lg bg-emerald-950/50 border border-emerald-600/50 text-xs text-emerald-200 flex items-center justify-center gap-2">
                  <Check className="w-4 h-4 text-emerald-400" />
                  <span>ንስሐዎ በክህነት ሥልጣን ተጠናቋል። በሰላም ሂዱ!</span>
                </div>
              )}
            </div>
          )}

        </div>

      </div>

    </div>
  );
};
