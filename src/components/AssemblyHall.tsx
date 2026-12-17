import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  Hand,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  Users,
  Send,
  MessageSquare,
  Share2,
  RefreshCw,
  Copy,
  Check,
  Wifi,
  AlertTriangle,
  Sparkles,
  ArrowUpCircle,
  ArrowDownCircle,
  Sun,
  Moon,
  Armchair,
  ZoomIn,
  ZoomOut,
  Layers,
  ChevronDown,
  ChevronUp,
  Zap,
  Globe,
} from 'lucide-react';
import { UserProfile } from '../types';
import {
  DEFAULT_FAST_RTC_CONFIG,
  fetchLiveKitToken,
  fetchWebRTCConfig,
  getCachedWebRTCConfig,
  getRealtimeWsUrl,
} from '../services/api';
import { toggleSpiritualHymn, stopSpiritualHymn, playChurchBell } from '../utils/audio';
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
import { onAuthStateChanged } from 'firebase/auth';
import {
  auth,
  sendAbatRoomMessage,
  subscribeAbatRoomMessages,
  syncAbatRoomMetadata,
} from '../firebase';

interface AssemblyHallProps {
  user: UserProfile;
  onLeaveMeeting?: () => void;
  onLiveCountChange?: (count: number) => void;
}

type VideoQualityPreset = '1080p' | '720p' | '360p';

const QUALITY_MAP: Record<VideoQualityPreset, { width: number; height: number; maxBitrate: number; label: string }> = {
  '1080p': { width: 1920, height: 1080, maxBitrate: 1_800_000, label: 'Ultra HD 1080p' },
  '720p': { width: 1280, height: 720, maxBitrate: 950_000, label: 'HD 720p (ቀንና ሌሊት)' },
  '360p': { width: 640, height: 360, maxBitrate: 320_000, label: 'ፈጣን 360p' },
};

interface RemotePeer {
  peerId: string;
  userName: string;
  baptismalName: string;
  role: string;
  stream: MediaStream | null;
  relayFrame?: string | null;
  connectionState: string;
  isMicOn: boolean;
  isVideoOn: boolean;
  isHandRaised: boolean;
  isScreenSharing: boolean;
  onStage?: boolean;
  seatNumber?: number | null;
}

interface ChatMessage {
  id: string;
  sender: string;
  text: string;
  time: string;
  isPriest?: boolean;
}

interface FloatingReaction {
  id: number;
  emoji: string;
  sender: string;
  x: number;
}

async function applySenderPriority(
  sender: RTCRtpSender | undefined,
  kind: 'audio' | 'video',
  quality: VideoQualityPreset,
  tier: NetworkTier = 'good',
  voiceOnlyMode = false
) {
  await applySenderVoiceFirstQoS(sender, kind, {
    tier,
    preferredVideoBitrate: QUALITY_MAP[quality].maxBitrate,
    preferredVideoFps: quality === '360p' ? 24 : 30,
    voiceOnlyMode,
  });
}

async function applyStudioEncoderTuning(
  pc: RTCPeerConnection,
  quality: VideoQualityPreset,
  tier: NetworkTier = 'good',
  voiceOnlyMode = false
) {
  applyReceiverPlayoutHint(pc, tier);
  for (const sender of pc.getSenders()) {
    if (!sender.track) continue;
    await applySenderPriority(
      sender,
      sender.track.kind === 'audio' ? 'audio' : 'video',
      quality,
      tier,
      voiceOnlyMode
    );
  }
}

// Dedicated persistent audio mount per connected peer so focusing seats or main stage never cuts voice
const PeerAudioMount: React.FC<{
  peer: RemotePeer;
  isGlobalAudioMuted: boolean;
  onBlockedStateChange: (peerId: string, blocked: boolean) => void;
}> = ({ peer, isGlobalAudioMuted, onBlockedStateChange }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const attachedTrackIdRef = useRef<string | null>(null);

  useEffect(() => {
    const audioEl = audioRef.current;
    const stream = peer.stream;
    if (!audioEl || !stream) {
      attachedTrackIdRef.current = null;
      if (audioEl) audioEl.srcObject = null;
      onBlockedStateChange(peer.peerId, false);
      return;
    }

    const syncAudio = () => {
      const audioTrack = stream.getAudioTracks()[0];
      audioEl.muted = isGlobalAudioMuted;
      audioEl.volume = 1.0;
      if (!audioTrack) {
        attachedTrackIdRef.current = null;
        if (audioEl.srcObject) audioEl.srcObject = null;
        onBlockedStateChange(peer.peerId, false);
        return;
      }
      if (attachedTrackIdRef.current !== audioTrack.id || !audioEl.srcObject) {
        attachedTrackIdRef.current = audioTrack.id;
        audioEl.srcObject = new MediaStream([audioTrack]);
      }
      if (!isGlobalAudioMuted) {
        audioEl
          .play()
          .then(() => onBlockedStateChange(peer.peerId, false))
          .catch(() => onBlockedStateChange(peer.peerId, true));
      } else {
        onBlockedStateChange(peer.peerId, false);
      }
    };

    syncAudio();
    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.addEventListener('unmute', syncAudio);
    }
    const poll = window.setInterval(() => {
      audioEl.muted = isGlobalAudioMuted;
      if (!isGlobalAudioMuted && stream.getAudioTracks().length > 0 && audioEl.paused) {
        audioEl
          .play()
          .then(() => onBlockedStateChange(peer.peerId, false))
          .catch(() => {});
      }
    }, 550);

    return () => {
      clearInterval(poll);
      if (audioTrack) {
        audioTrack.removeEventListener('unmute', syncAudio);
      }
    };
  }, [peer.stream, peer.peerId, isGlobalAudioMuted, onBlockedStateChange]);

  return <audio ref={audioRef} autoPlay playsInline muted={isGlobalAudioMuted} className="hidden" />;
};

// Live video/relay renderer usable on both Main Stage and 24 Numbered Seats
const LivePeerSurface: React.FC<{
  peer: RemotePeer;
  lightMode: VideoLightMode;
  zoomPct?: number;
  onVideoHealthChange?: (peerId: string, hasDecodedFrames: boolean) => void;
  compact?: boolean;
}> = ({ peer, lightMode, zoomPct = 100, onVideoHealthChange, compact = false }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [hasDecodedVideo, setHasDecodedVideo] = useState(false);
  const [hasLiveVideoTrack, setHasLiveVideoTrack] = useState(false);
  const [detectedLight, setDetectedLight] = useState<DetectedLighting>('dim');

  const checkVideoFrames = useCallback(() => {
    const vid = videoRef.current;
    const ready = Boolean(vid && vid.videoWidth > 0 && vid.videoHeight > 0);
    setHasDecodedVideo((prev) => {
      if (prev !== ready) {
        onVideoHealthChange?.(peer.peerId, ready);
      }
      return ready;
    });
  }, [onVideoHealthChange, peer.peerId]);

  useEffect(() => {
    const stream = peer.stream;
    const videoEl = videoRef.current;
    if (!stream) {
      setHasDecodedVideo(false);
      setHasLiveVideoTrack(false);
      onVideoHealthChange?.(peer.peerId, false);
      return;
    }

    const updateTrackStatus = () => {
      setHasLiveVideoTrack(stream.getVideoTracks().some((t) => t.readyState === 'live' && !t.muted));
    };
    updateTrackStatus();

    const tracks = stream.getVideoTracks();
    tracks.forEach((t) => {
      t.addEventListener('unmute', updateTrackStatus);
      t.addEventListener('mute', updateTrackStatus);
      t.addEventListener('ended', updateTrackStatus);
    });

    if (videoEl) {
      if (videoEl.srcObject !== stream) {
        videoEl.srcObject = stream;
      }
      videoEl.defaultMuted = true;
      videoEl.muted = true;
      videoEl.play().catch(() => {});
    }

    checkVideoFrames();
    const t0 = window.setTimeout(checkVideoFrames, 120);
    const poll = window.setInterval(() => {
      updateTrackStatus();
      checkVideoFrames();
      if (videoEl && videoEl.paused && stream.getVideoTracks().length > 0) {
        videoEl.play().catch(() => {});
      }
    }, 500);

    const lightPoll = window.setInterval(() => {
      if (lightMode !== 'auto') return;
      const luma = sampleElementBrightness(videoEl);
      if (luma !== null) setDetectedLight((prev) => classifyBrightness(luma, prev));
    }, 1100);

    return () => {
      clearTimeout(t0);
      clearInterval(poll);
      clearInterval(lightPoll);
      tracks.forEach((t) => {
        t.removeEventListener('unmute', updateTrackStatus);
        t.removeEventListener('mute', updateTrackStatus);
        t.removeEventListener('ended', updateTrackStatus);
      });
    };
  }, [peer.stream, peer.peerId, checkVideoFrames, onVideoHealthChange, lightMode]);

  const hasWebRtcVideo = Boolean(
    peer.stream && (hasDecodedVideo || (hasLiveVideoTrack && peer.isVideoOn !== false))
  );
  const hasRelayVideo = Boolean(!hasWebRtcVideo && peer.relayFrame);
  const showVisualFeed = hasWebRtcVideo || hasRelayVideo;
  const filterCss = resolveVideoFilterCss(lightMode, detectedLight);
  const zoomStyle = zoomPct !== 100 ? { transform: `scale(${zoomPct / 100})` } : undefined;

  return (
    <>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        onLoadedMetadata={() => {
          videoRef.current?.play().catch(() => {});
          checkVideoFrames();
        }}
        onLoadedData={checkVideoFrames}
        onCanPlay={checkVideoFrames}
        onPlaying={checkVideoFrames}
        onResize={checkVideoFrames}
        style={{ filter: filterCss, ...zoomStyle }}
        className={`absolute inset-0 w-full h-full object-cover transition-transform duration-150 ${
          hasWebRtcVideo ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      />
      {hasRelayVideo && peer.relayFrame && (
        <img
          src={peer.relayFrame}
          alt={peer.baptismalName || peer.userName}
          style={{ filter: filterCss, ...zoomStyle }}
          className="absolute inset-0 w-full h-full object-cover transition-transform duration-150"
        />
      )}
      {!showVisualFeed && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#121826] text-stone-200 p-3 text-center">
          <div
            className={`${
              compact ? 'w-11 h-11 text-base' : 'w-16 h-16 text-xl'
            } rounded-full bg-amber-950/90 border border-amber-500/50 flex items-center justify-center font-extrabold text-amber-300`}
          >
            {(peer.baptismalName || peer.userName || 'ተ').charAt(0)}
          </div>
          {!compact && (
            <p className="text-xs text-stone-400 mt-2 max-w-xs leading-relaxed">
              {!peer.stream && !peer.relayFrame
                ? 'ቪዲዮና ድምፅ በመገናኘት ላይ...'
                : peer.isVideoOn === false
                ? 'ካሜራ ዝግ ነው'
                : 'ምስል በመቀበል ላይ...'}
            </p>
          )}
        </div>
      )}
    </>
  );
};

// Lightweight live self-preview mirror for occupied seat card when user is not currently focused on main stage
const SelfSeatPreview: React.FC<{
  stream: MediaStream | null;
  isVideoOn: boolean;
  mirror: boolean;
  lightMode: VideoLightMode;
  initialChar: string;
}> = ({ stream, isVideoOn, mirror, lightMode, initialChar }) => {
  const vidRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = vidRef.current;
    if (!el || !stream || !isVideoOn) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    el.defaultMuted = true;
    el.muted = true;
    el.play().catch(() => {});
  }, [stream, isVideoOn]);

  if (!stream || !isVideoOn) {
    return (
      <div className="absolute inset-0 flex items-center justify-center bg-[#121826]">
        <div className="w-11 h-11 rounded-full bg-amber-950/90 border border-amber-500/60 flex items-center justify-center text-base font-extrabold text-amber-300">
          {initialChar}
        </div>
      </div>
    );
  }

  return (
    <video
      ref={vidRef}
      autoPlay
      playsInline
      muted
      style={{ filter: resolveVideoFilterCss(lightMode, 'dim') }}
      className={`absolute inset-0 w-full h-full object-cover ${mirror ? 'mirror' : ''}`}
    />
  );
};

export const AssemblyHall: React.FC<AssemblyHallProps> = ({ user, onLiveCountChange }) => {
  const ROOM_ID = 'assembly-zoom-main';
  const effectiveName = user.baptismalName || user.fullName || 'ተሳታፊ';
  const effectiveFullName = user.fullName || user.baptismalName || 'ተሳታፊ';

  const [activeTabPanel, setActiveTabPanel] = useState<'chat' | 'participants' | 'none'>('none');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [videoZoomPct, setVideoZoomPct] = useState<number>(100);
  const [focusedStageId, setFocusedStageId] = useState<string | null>(null);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [showStageDetails, setShowStageDetails] = useState(false);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [initialNetInfo] = useState(() => detectInitialNetworkTier());
  const [videoQuality, setVideoQuality] = useState<VideoQualityPreset>(() =>
    initialNetInfo.tier === 'weak' ? '360p' : '720p'
  );
  const [networkTier, setNetworkTier] = useState<NetworkTier>(initialNetInfo.tier);
  const [liveRttMs, setLiveRttMs] = useState<number | null>(initialNetInfo.rttMs ?? null);
  const [voiceOnlyMode, setVoiceOnlyMode] = useState(false);
  const [lightMode, setLightMode] = useState<VideoLightMode>('auto');
  const [localDetectedLight, setLocalDetectedLight] = useState<DetectedLighting>('dim');

  // Scalability & SFU Telemetry state
  const [broadcastMode, setBroadcastMode] = useState<'interactive-mesh' | 'stage-broadcast' | 'livekit-sfu'>('interactive-mesh');
  const [liveKitActive, setLiveKitActive] = useState(false);
  const [selfOnStage, setSelfOnStage] = useState(true);
  const [selfSeatNumber, setSelfSeatNumber] = useState<number | null>(1);
  const [serverClientCount, setServerClientCount] = useState<number>(1);

  // Media state
  const [isVideoOn, setIsVideoOn] = useState(true);
  const [isMicOn, setIsMicOn] = useState(true);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isHandRaised, setIsHandRaised] = useState(false);
  const [audioHymnPlaying, setAudioHymnPlaying] = useState(false);
  const [isGlobalAudioMuted, setIsGlobalAudioMuted] = useState(false);
  const [mediaWarning, setMediaWarning] = useState<string | null>(null);
  const [requestingMedia, setRequestingMedia] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [wsDiagnostic, setWsDiagnostic] = useState<string | null>(null);
  const [wsRelayActive, setWsRelayActive] = useState(false);
  const [videoRelayForced, setVideoRelayForced] = useState(false);
  const [audioRelayForced, setAudioRelayForced] = useState(false);
  const [webrtcAudioVerified, setWebrtcAudioVerified] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [rtcAudioBlockedPeers, setRtcAudioBlockedPeers] = useState<Record<string, boolean>>({});
  const [wsReconnectNonce, setWsReconnectNonce] = useState(0);

  // Real Connected Remote Peers
  const [remotePeers, setRemotePeers] = useState<RemotePeer[]>([]);
  const [floatingReactions, setFloatingReactions] = useState<FloatingReaction[]>([]);

  // Chat
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [newChatText, setNewChatText] = useState('');

  // Refs — unique per browser tab/connection so two devices on same account NEVER collide!
  const selfPeerIdRef = useRef<string>(
    `${user.id || 'guest'}-${Math.random().toString(36).slice(2, 7)}`
  );
  const selfSeatNumberRef = useRef<number | null>(1);
  selfSeatNumberRef.current = selfSeatNumber;
  const peerSeatMapRef = useRef<Map<string, number | null>>(new Map());
  const stageBoxRef = useRef<HTMLDivElement | null>(null);
  const micBarRef = useRef<HTMLDivElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const micAnalyserSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const isSpeakingRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const liveKitRoomRef = useRef<any>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const remoteStreamsMapRef = useRef<Map<string, MediaStream>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const pendingRenegotiationRef = useRef<Set<string>>(new Set());
  const webrtcVideoHealthRef = useRef<Map<string, boolean>>(new Map());
  const webrtcAudioFlowingRef = useRef<Map<string, boolean>>(new Map());
  const inboundAudioBytesRef = useRef<Map<string, { bytes: number; stalledChecks: number }>>(new Map());
  const wsAudioPlayerRef = useRef<WsMediaAudioPlayer | null>(null);
  const wsMediaSenderRef = useRef<WsMediaSender | null>(null);
  const rtcConfigRef = useRef<RTCConfiguration>({
    iceCandidatePoolSize: 6,
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require',
    iceServers: getCachedWebRTCConfig()?.iceServers || DEFAULT_FAST_RTC_CONFIG.iceServers,
  });
  const isMicOnRef = useRef(isMicOn);
  isMicOnRef.current = isMicOn;
  const isVideoOnRef = useRef(isVideoOn || isScreenSharing);
  isVideoOnRef.current = isVideoOn || isScreenSharing;
  const isHandRaisedRef = useRef(isHandRaised);
  isHandRaisedRef.current = isHandRaised;
  const isScreenSharingRef = useRef(isScreenSharing);
  isScreenSharingRef.current = isScreenSharing;
  const wsRelayActiveRef = useRef(wsRelayActive);
  wsRelayActiveRef.current = wsRelayActive;
  const videoRelayForcedRef = useRef(videoRelayForced);
  videoRelayForcedRef.current = videoRelayForced;
  const audioRelayForcedRef = useRef(audioRelayForced);
  audioRelayForcedRef.current = audioRelayForced;
  const isGlobalAudioMutedRef = useRef(isGlobalAudioMuted);
  isGlobalAudioMutedRef.current = isGlobalAudioMuted;
  const remotePeersRef = useRef<RemotePeer[]>(remotePeers);
  remotePeersRef.current = remotePeers;
  const videoQualityRef = useRef<VideoQualityPreset>(videoQuality);
  videoQualityRef.current = videoQuality;
  const networkTierRef = useRef<NetworkTier>(networkTier);
  networkTierRef.current = networkTier;
  const voiceOnlyModeRef = useRef<boolean>(voiceOnlyMode);
  voiceOnlyModeRef.current = voiceOnlyMode;
  const wsRttMsRef = useRef<number | null>(liveRttMs);
  const lightModeRef = useRef<VideoLightMode>(lightMode);
  lightModeRef.current = lightMode;
  const liveKitActiveRef = useRef(liveKitActive);
  liveKitActiveRef.current = liveKitActive;

  const meetingContainerRef = useRef<HTMLDivElement | null>(null);
  const chatBottomRef = useRef<HTMLDivElement | null>(null);

  const syncAllConnectionsQoS = useCallback(
    (tier: NetworkTier, quality: VideoQualityPreset, voiceOnly: boolean) => {
      wsAudioPlayerRef.current?.setNetworkTier(voiceOnly ? 'weak' : tier);
      peerConnectionsRef.current.forEach((pc) => {
        applyStudioEncoderTuning(pc, quality, tier, voiceOnly);
      });
      if (liveKitRoomRef.current?.localParticipant) {
        liveKitRoomRef.current.localParticipant.trackPublications?.forEach((pub: any) => {
          if (pub.track?.sender) {
            const kind = pub.track.kind === 'audio' ? 'audio' : 'video';
            applySenderPriority(pub.track.sender, kind, quality, tier, voiceOnly);
          }
        });
      }
      const videoTrack = localStreamRef.current?.getVideoTracks()[0];
      if (videoTrack && !voiceOnly) {
        if (tier === 'weak') {
          videoTrack
            .applyConstraints({
              width: { ideal: 426, max: 640 },
              height: { ideal: 240, max: 360 },
              frameRate: { ideal: 12, max: 15 },
            })
            .catch(() => {});
        } else {
          const spec = QUALITY_MAP[quality];
          const targetFps = tier === 'moderate' ? 20 : quality === '360p' ? 24 : 30;
          videoTrack
            .applyConstraints({
              width: { ideal: spec.width },
              height: { ideal: spec.height },
              frameRate: { ideal: targetFps, max: 30 },
            })
            .catch(() => {});
        }
      }
    },
    []
  );

  const handlePeerVideoHealthChange = useCallback((peerId: string, hasDecodedFrames: boolean) => {
    webrtcVideoHealthRef.current.set(peerId, hasDecodedFrames);
  }, []);

  const handleAudioBlockedStateChange = useCallback((peerId: string, blocked: boolean) => {
    setRtcAudioBlockedPeers((prev) => {
      if (Boolean(prev[peerId]) === blocked) return prev;
      return { ...prev, [peerId]: blocked };
    });
  }, []);

  const unlockRemoteAudio = useCallback(() => {
    prewarmAudioPlayback();
    wsAudioPlayerRef.current?.unlock().then((ok) => {
      if (ok) setAudioBlocked(false);
    });
    wsMediaSenderRef.current?.resumeAudio();
    if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
      audioContextRef.current.resume().catch(() => {});
    }
    if (typeof document !== 'undefined') {
      document.querySelectorAll('audio').forEach((el) => {
        if (!isGlobalAudioMutedRef.current && el.srcObject) {
          el.muted = false;
          el.play().catch(() => {});
        }
      });
    }
  }, []);

  const triggerReaction = useCallback((emoji: string, sender: string) => {
    const id = Date.now() + Math.random();
    const x = Math.floor(15 + Math.random() * 70);
    setFloatingReactions((prev) => [...prev, { id, emoji, sender, x }]);
    setTimeout(() => {
      setFloatingReactions((prev) => prev.filter((r) => r.id !== id));
    }, 2800);
  }, []);

  const createPeerConnection = useCallback((targetPeerId: string) => {
    const existing = peerConnectionsRef.current.get(targetPeerId);
    if (existing && existing.signalingState !== 'closed') {
      return existing;
    }

    const pc = new RTCPeerConnection({
      ...rtcConfigRef.current,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
      iceCandidatePoolSize: 6,
    });
    peerConnectionsRef.current.set(targetPeerId, pc);

    const localStream = screenStreamRef.current || localStreamRef.current;
    if (localStream && localStream.getTracks().length > 0) {
      localStream.getTracks().forEach((track) => {
        pc.addTrack(track, localStream);
      });
      if (localStream.getAudioTracks().length === 0) {
        pc.addTransceiver('audio', { direction: 'sendrecv' });
      }
      if (localStream.getVideoTracks().length === 0) {
        pc.addTransceiver('video', { direction: 'sendrecv' });
      }
    } else {
      // Pre-allocate sendrecv transceivers so ICE/SDP connects in <50ms before camera/mic resolves
      pc.addTransceiver('audio', { direction: 'sendrecv' });
      pc.addTransceiver('video', { direction: 'sendrecv' });
    }

    pc.onicecandidate = (event) => {
      if (liveKitRoomRef.current) return;
      if (event.candidate && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'webrtc-signal',
            roomId: ROOM_ID,
            targetPeerId,
            signal: { candidate: event.candidate },
          })
        );
      }
    };

    const syncStreamState = (track?: MediaStreamTrack, forceUnmutedVisual = false) => {
      let peerStream = remoteStreamsMapRef.current.get(targetPeerId);
      if (!peerStream) {
        peerStream = new MediaStream();
        remoteStreamsMapRef.current.set(targetPeerId, peerStream);
      }
      if (track) {
        peerStream.getTracks().forEach((t) => {
          if (t.kind === track.kind && t.id !== track.id) {
            peerStream!.removeTrack(t);
          }
        });
        if (!peerStream.getTracks().some((t) => t.id === track.id)) {
          peerStream.addTrack(track);
        }
      }
      const wrapped = new MediaStream(peerStream.getTracks());
      const hasLiveVid = wrapped.getVideoTracks().some((t) => t.readyState === 'live' && !t.muted);
      const hasLiveAud = wrapped.getAudioTracks().some((t) => t.readyState === 'live' && !t.muted);
      setRemotePeers((prev) => {
        const exists = prev.some((p) => p.peerId === targetPeerId);
        if (!exists) {
          return [
            ...prev,
            {
              peerId: targetPeerId,
              userName: 'ተሳታፊ',
              baptismalName: 'ተሳታፊ',
              role: 'child',
              stream: wrapped,
              connectionState: pc.iceConnectionState || 'connecting',
              isMicOn: hasLiveAud || wrapped.getAudioTracks().length > 0,
              isVideoOn: hasLiveVid || wrapped.getVideoTracks().length > 0,
              isHandRaised: false,
              isScreenSharing: false,
              onStage: true,
            },
          ];
        }
        return prev.map((p) =>
          p.peerId === targetPeerId
            ? {
                ...p,
                stream: wrapped,
                isVideoOn: forceUnmutedVisual && track?.kind === 'video' ? true : p.isVideoOn || hasLiveVid,
                isMicOn: forceUnmutedVisual && track?.kind === 'audio' ? true : p.isMicOn || hasLiveAud,
              }
            : p
        );
      });
    };

    pc.ontrack = (event) => {
      applyReceiverPlayoutHint(pc, networkTierRef.current);
      syncStreamState(event.track, !event.track.muted);
      event.track.onunmute = () => syncStreamState(event.track, true);
    };

    const handleConnState = () => {
      if (liveKitRoomRef.current) return;
      const state = pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed'
        ? pc.iceConnectionState
        : pc.connectionState || pc.iceConnectionState;
      setRemotePeers((prev) =>
        prev.map((p) => (p.peerId === targetPeerId ? { ...p, connectionState: state } : p))
      );
      if (state === 'connected' || state === 'completed') {
        applyStudioEncoderTuning(pc, videoQualityRef.current, networkTierRef.current, voiceOnlyModeRef.current);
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
        pendingRenegotiationRef.current.has(targetPeerId) &&
        wsRef.current?.readyState === WebSocket.OPEN &&
        !liveKitRoomRef.current
      ) {
        pendingRenegotiationRef.current.delete(targetPeerId);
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
          wsRef.current.send(
            JSON.stringify({
              type: 'webrtc-signal',
              roomId: ROOM_ID,
              targetPeerId,
              signal: { sdp: tunedOffer },
            })
          );
        } catch {}
      }
    };

    return pc;
  }, []);

  const flushIceCandidates = async (peerId: string, pc: RTCPeerConnection) => {
    const queue = pendingIceRef.current.get(peerId) || [];
    if (queue.length === 0) return;
    pendingIceRef.current.set(peerId, []);
    for (const cand of queue) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {}
    }
  };

  // Boot sequence: 1) High-Def 1080p Camera + 48kHz Studio Audio, 2) WebRTC / LiveKit SFU, 3) Signaling WS
  useEffect(() => {
    let isCancelled = false;

    const acquireInitialMedia = async (): Promise<MediaStream | null> => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setIsVideoOn(false);
        setIsMicOn(false);
        setMediaWarning('ካሜራ ለመክፈት HTTPS ደህንነቱ የተጠበቀ ግንኙነት ያስፈልጋል።');
        return null;
      }

      const hdAudioConstraints = getVoiceOptimizedAudioConstraints();

      const initialSpec = QUALITY_MAP[videoQualityRef.current];
      const initialTier = networkTierRef.current;
      const attempts: Array<{ constraints: MediaStreamConstraints; label: string }> = [
        {
          label: initialSpec.label,
          constraints: {
            video: {
              facingMode: 'user',
              width: { ideal: initialTier === 'weak' ? 426 : initialSpec.width, min: 240 },
              height: { ideal: initialTier === 'weak' ? 240 : initialSpec.height, min: 180 },
              frameRate: {
                ideal: initialTier === 'weak' ? 15 : videoQualityRef.current === '360p' ? 24 : 30,
                max: 30,
              },
            },
            audio: hdAudioConstraints,
          },
        },
        {
          label: 'standard-cam-mic',
          constraints: { video: { facingMode: 'user' }, audio: hdAudioConstraints },
        },
        {
          label: 'any-cam-mic',
          constraints: { video: true, audio: true },
        },
        {
          label: 'audio-only',
          constraints: { audio: hdAudioConstraints },
        },
        {
          label: 'video-only',
          constraints: { video: true },
        },
      ];

      let lastErrName = '';
      for (const attempt of attempts) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia(attempt.constraints);
          const hasVideo = stream.getVideoTracks().length > 0;
          const hasAudio = stream.getAudioTracks().length > 0;
          isVideoOnRef.current = hasVideo;
          isMicOnRef.current = hasAudio;
          setIsVideoOn(hasVideo);
          setIsMicOn(hasAudio);
          if (!hasVideo) {
            setMediaWarning('ካሜራ አልተገኘም ወይም ፍቃድ ይፈልጋል፤ «ካሜራና ማይክ ፍቀድ / ክፈት» የሚለውን ይጫኑ።');
          } else {
            setMediaWarning(null);
            enhanceCameraTrackHardware(stream.getVideoTracks()[0], lightModeRef.current);
          }
          return stream;
        } catch (err: any) {
          lastErrName = err?.name || '';
        }
      }

      isVideoOnRef.current = false;
      isMicOnRef.current = false;
      setIsVideoOn(false);
      setIsMicOn(false);
      if (lastErrName === 'NotAllowedError' || lastErrName === 'PermissionDeniedError') {
        setMediaWarning('የስልክዎ/ብራውዘርዎ ካሜራ ፍቃድ ተዘግቷል፤ ከላይ ያለውን «ካሜራና ማይክ ፍቀድ / ክፈት» ይንኩ ወይም በብራውዘር አድራሻ አሞሌ 🔒 ላይ Camera → Allow ያድርጉ።');
      } else {
        setMediaWarning('ካሜራ ለማብራት «ካሜራና ማይክ ፍቀድ / ክፈት» የሚለውን ይጫኑ።');
      }
      return null;
    };

    const boot = async () => {
      prewarmAudioPlayback();
      if (!wsAudioPlayerRef.current) {
        wsAudioPlayerRef.current = new WsMediaAudioPlayer((blocked) => setAudioBlocked(blocked));
        wsAudioPlayerRef.current.setNetworkTier(voiceOnlyModeRef.current ? 'weak' : networkTierRef.current);
      }

      let reconnectTimer: number | null = null;
      let keepaliveTimer: number | null = null;
      let diagTimer: number | null = null;

      // Launch Media, ICE/SFU Config, and WebSocket Signaling IN PARALLEL for instant peer connection!
      const cachedExt = getCachedWebRTCConfig();
      const rtcConfigPromise = cachedExt
        ? Promise.resolve(cachedExt)
        : fetchWebRTCConfig().then((extConfig) => {
            rtcConfigRef.current = {
              iceServers: extConfig.iceServers,
              iceCandidatePoolSize: 6,
              bundlePolicy: 'max-bundle',
              rtcpMuxPolicy: 'require',
            };
            return extConfig;
          });

      if (cachedExt) {
        rtcConfigRef.current = {
          iceServers: cachedExt.iceServers,
          iceCandidatePoolSize: 6,
          bundlePolicy: 'max-bundle',
          rtcpMuxPolicy: 'require',
        };
      }

      let lkImportPromise: Promise<typeof import('livekit-client')> | null = null;

      const publishStreamToLiveKit = async (lkRoom: any, Track: any, stream: MediaStream) => {
        const qSpec = QUALITY_MAP[videoQualityRef.current];
        const fps = videoQualityRef.current === '360p' ? 24 : 30;
        await Promise.all(
          stream.getTracks().map(async (t) => {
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
                  if (pub?.track?.sender) {
                    applySenderPriority(pub.track.sender, 'audio', videoQualityRef.current);
                  }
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
                      maxBitrate: qSpec.maxBitrate,
                      maxFramerate: fps,
                    },
                    degradationPreference: 'maintain-framerate',
                  });
                  if (pub?.track?.sender) {
                    applySenderPriority(pub.track.sender, 'video', videoQualityRef.current);
                  }
                }
              }
            } catch {}
          })
        );
      };

      const mediaPromise = acquireInitialMedia().then(async (acquiredStream) => {
        if (isCancelled) {
          acquiredStream?.getTracks().forEach((t) => t.stop());
          return null;
        }
        if (!acquiredStream) return null;

        localStreamRef.current = acquiredStream;
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = acquiredStream;
          localVideoRef.current.play().catch(() => {});
        }

        // Studio Mic Meter driven directly via DOM ref (zero 60fps whole-room React re-renders)
        if (acquiredStream.getAudioTracks().length > 0) {
          try {
            const ctx = getSharedAudioContext();
            if (ctx) {
              audioContextRef.current = ctx;
              if (ctx.state === 'suspended') ctx.resume().catch(() => {});
              try {
                micAnalyserSourceRef.current?.disconnect();
              } catch {}
              const source = ctx.createMediaStreamSource(new MediaStream([acquiredStream.getAudioTracks()[0]]));
              const analyser = ctx.createAnalyser();
              analyser.fftSize = 64;
              micAnalyserSourceRef.current = source;
              analyserRef.current = analyser;
              source.connect(analyser);

              const dataArray = new Uint8Array(analyser.frequencyBinCount);
              let lastMeterAt = 0;
              const updateVol = (now = 0) => {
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
                  if (micBarRef.current) {
                    micBarRef.current.style.width = `${pct}%`;
                  }
                  const speakingNow = pct > 12 && isMicOnRef.current;
                  if (speakingNow !== isSpeakingRef.current) {
                    isSpeakingRef.current = speakingNow;
                    setIsSpeaking(speakingNow);
                  }
                }
                animFrameRef.current = requestAnimationFrame(updateVol);
              };
              animFrameRef.current = requestAnimationFrame(updateVol);
            }
          } catch {}
        }

        // If LiveKit connected before camera/mic finished, publish tracks immediately
        if (liveKitRoomRef.current) {
          try {
            const { Track } = await (lkImportPromise || import('livekit-client'));
            await publishStreamToLiveKit(liveKitRoomRef.current, Track, acquiredStream);
          } catch {}
        } else if (peerConnectionsRef.current.size > 0) {
          // Swap tracks directly into pre-allocated sendrecv transceivers (0ms delay, queued renegotiation if busy)
          await Promise.all(
            Array.from(peerConnectionsRef.current.entries()).map(async ([peerId, pc]) => {
              let needsRenegotiation = false;
              for (const t of acquiredStream.getTracks()) {
                const matching = pc.getTransceivers().find(
                  (tr) => tr.sender?.track?.kind === t.kind || tr.receiver?.track?.kind === t.kind
                );
                if (matching) {
                  try {
                    if (matching.direction !== 'sendrecv') {
                      matching.direction = 'sendrecv';
                      needsRenegotiation = true;
                    }
                    await matching.sender.replaceTrack(t);
                  } catch {
                    needsRenegotiation = true;
                  }
                } else {
                  pc.addTrack(t, acquiredStream);
                  needsRenegotiation = true;
                }
              }
              await applyStudioEncoderTuning(pc, videoQualityRef.current, networkTierRef.current, voiceOnlyModeRef.current);
              if (needsRenegotiation) {
                if (pc.signalingState === 'stable' && wsRef.current?.readyState === WebSocket.OPEN) {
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
                    wsRef.current.send(
                      JSON.stringify({
                        type: 'webrtc-signal',
                        roomId: ROOM_ID,
                        targetPeerId: peerId,
                        signal: { sdp: tunedOffer },
                      })
                    );
                  } catch {}
                } else {
                  pendingRenegotiationRef.current.add(peerId);
                }
              }
            })
          );
        }

        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: 'room-media-state',
              isMicOn: acquiredStream.getAudioTracks().length > 0 && isMicOnRef.current,
              isVideoOn: acquiredStream.getVideoTracks().length > 0 && isVideoOnRef.current,
              isHandRaised: isHandRaisedRef.current,
              isScreenSharing: isScreenSharingRef.current,
            })
          );
        }
        return acquiredStream;
      });

      const sfuConnectPromise = (async (): Promise<boolean> => {
        try {
          const extConfig = await rtcConfigPromise;
          if (isCancelled || !extConfig.sfuConfigured) {
            return false;
          }
          lkImportPromise = import('livekit-client');
          const [lkData, lkSdk] = await Promise.all([
            fetchLiveKitToken(
              ROOM_ID,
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
          const initialSpec = QUALITY_MAP[videoQualityRef.current];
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
                maxBitrate: initialSpec.maxBitrate,
                maxFramerate: videoQualityRef.current === '360p' ? 24 : 30,
              },
              degradationPreference: 'maintain-framerate',
            },
          });
          liveKitRoomRef.current = lkRoom;

          const syncLkParticipants = () => {
            const list: RemotePeer[] = [];
            lkRoom.remoteParticipants.forEach((rp) => {
              const tracks: MediaStreamTrack[] = [];
              rp.trackPublications.forEach((pub) => {
                if (pub.track?.mediaStreamTrack) {
                  tracks.push(pub.track.mediaStreamTrack);
                }
              });
              list.push({
                peerId: rp.identity,
                userName: rp.name || rp.identity,
                baptismalName: rp.name || rp.identity,
                role: 'attendee',
                stream: tracks.length > 0 ? new MediaStream(tracks) : null,
                connectionState: 'connected',
                isMicOn: rp.isMicrophoneEnabled,
                isVideoOn: rp.isCameraEnabled,
                isHandRaised: false,
                isScreenSharing: rp.isScreenShareEnabled,
                onStage: true,
                seatNumber: peerSeatMapRef.current.get(rp.identity) ?? null,
              });
            });
            setRemotePeers(list);
            setServerClientCount(1 + lkRoom.remoteParticipants.size);
          };

          lkRoom
            .on(RoomEvent.ParticipantConnected, syncLkParticipants)
            .on(RoomEvent.ParticipantDisconnected, syncLkParticipants)
            .on(RoomEvent.TrackSubscribed, () => {
              syncLkParticipants();
              unlockRemoteAudio();
            })
            .on(RoomEvent.TrackUnsubscribed, syncLkParticipants)
            .on(RoomEvent.TrackMuted, syncLkParticipants)
            .on(RoomEvent.TrackUnmuted, syncLkParticipants)
            .on(RoomEvent.LocalTrackPublished, (pub) => {
              if (pub.track?.sender) {
                applySenderPriority(
                  pub.track.sender,
                  pub.track.kind === Track.Kind.Audio ? 'audio' : 'video',
                  videoQualityRef.current
                );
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
            rtcConfig: { iceServers: extConfig.iceServers },
          });
          if (isCancelled) {
            lkRoom.disconnect();
            liveKitRoomRef.current = null;
            return false;
          }
          setLiveKitActive(true);
          setBroadcastMode('livekit-sfu');
          wsMediaSenderRef.current?.stop();
          wsMediaSenderRef.current = null;
          setWsRelayActive(false);
          setVideoRelayForced(false);
          setAudioRelayForced(false);
          peerConnectionsRef.current.forEach((pc) => pc.close());
          peerConnectionsRef.current.clear();

          syncLkParticipants();
          const acquiredStream = localStreamRef.current || (await mediaPromise);
          if (acquiredStream && !isCancelled) {
            await publishStreamToLiveKit(lkRoom, Track, acquiredStream);
            syncLkParticipants();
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
          console.warn('LiveKit SFU fallback to built-in Relay/Stage WS:', err);
          return false;
        }
      })();

      const connectWebSocket = () => {
        if (isCancelled) return;
        const ws = new WebSocket(getRealtimeWsUrl());
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        if (diagTimer) clearTimeout(diagTimer);
        diagTimer = window.setTimeout(() => {
          if (!isCancelled && ws.readyState !== WebSocket.OPEN) {
            const onVercelNoBackend =
              typeof window !== 'undefined' &&
              window.location.hostname.includes('vercel.app') &&
              !(import.meta.env.VITE_API_URL || '').trim();
            setWsDiagnostic(
              onVercelNoBackend
                ? 'ይህ የVercel ገፅ ከቪዲዮ ሰርቨር ጋር አልተገናኘም! በቀጥታ የRender ሊንክዎን (.onrender.com) ይክፈቱ።'
                : 'ከቪዲዮ ሰርቨሩ ጋር ግንኙነት እየተሞከረ ነው... የኢንተርኔት ግንኙነትዎን ያረጋግጡ።'
            );
          }
        }, 4000);

        ws.onopen = () => {
          if (isCancelled) {
            ws.close();
            return;
          }
          if (diagTimer) clearTimeout(diagTimer);
          setWsConnected(true);
          setWsDiagnostic(null);

          const activeStream = screenStreamRef.current || localStreamRef.current;
          ws.send(
            JSON.stringify({
              type: 'join-room',
              roomId: ROOM_ID,
              userId: selfPeerIdRef.current,
              userName: effectiveFullName,
              baptismalName: effectiveName,
              role: user.role || 'attendee',
              isMicOn: isMicOnRef.current && Boolean(activeStream?.getAudioTracks().length),
              isVideoOn: !voiceOnlyModeRef.current && Boolean(activeStream?.getVideoTracks().length),
              seatNumber: selfSeatNumberRef.current,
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
            reconnectTimer = window.setTimeout(connectWebSocket, 800);
          }
        };

        ws.onerror = () => {
          // onclose will trigger auto-reconnect
        };

        ws.onmessage = async (event) => {
          if (event.data instanceof ArrayBuffer) {
            if (liveKitRoomRef.current) return;
            wsAudioPlayerRef.current?.playBinaryFrame(
              event.data,
              (senderPeerId) => {
                if (senderPeerId === selfPeerIdRef.current) return true;
                const senderPeer = remotePeersRef.current.find((p) => p.peerId === senderPeerId);
                const audioBytesFlowing = webrtcAudioFlowingRef.current.get(senderPeerId) === true;
                const hasLiveUnmutedTrack = Boolean(
                  senderPeer?.stream?.getAudioTracks().some((t) => t.readyState === 'live' && !t.muted)
                );
                return Boolean(
                  senderPeer &&
                    (senderPeer.connectionState === 'connected' || senderPeer.connectionState === 'completed') &&
                    audioBytesFlowing &&
                    hasLiveUnmutedTrack
                );
              },
              isGlobalAudioMutedRef.current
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
                if (remotePeersRef.current.length === 0) {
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
              setRemotePeers((prev) =>
                prev.map((p) =>
                  p.peerId === data.senderPeerId
                    ? { ...p, relayFrame: data.frame, isVideoOn: data.isVideoOn !== false }
                    : p
                )
              );
              return;
            } else if (data.type === 'ws-audio-chunk') {
              if (liveKitRoomRef.current || !data.senderPeerId || data.senderPeerId === selfPeerIdRef.current) return;
              const senderPeer = remotePeersRef.current.find((p) => p.peerId === data.senderPeerId);
              const audioBytesFlowing = webrtcAudioFlowingRef.current.get(data.senderPeerId) === true;
              const hasLiveUnmutedTrack = Boolean(
                senderPeer?.stream?.getAudioTracks().some((t) => t.readyState === 'live' && !t.muted)
              );
              const hasVerifiedWebRtcAudio =
                senderPeer &&
                (senderPeer.connectionState === 'connected' || senderPeer.connectionState === 'completed') &&
                audioBytesFlowing &&
                hasLiveUnmutedTrack;
              if (!hasVerifiedWebRtcAudio) {
                wsAudioPlayerRef.current?.playChunk(
                  data.senderPeerId,
                  data.pcm16,
                  data.sr || 16000,
                  isGlobalAudioMutedRef.current,
                  data.codec === 'adpcm' ? 'adpcm' : 'pcm16'
                );
              }
              return;
            }

            if (data.type === 'room-state') {
              if (Array.isArray(data.chatHistory) && data.chatHistory.length > 0) {
                setChatMessages(data.chatHistory);
              }
              if (typeof data.selfOnStage === 'boolean') {
                setSelfOnStage(data.selfOnStage);
              }
              if (typeof data.selfSeatNumber === 'number' || data.selfSeatNumber === null) {
                setSelfSeatNumber(data.selfSeatNumber);
              }
              if (data.broadcastMode && !liveKitRoomRef.current) {
                setBroadcastMode(data.broadcastMode);
              }
              if (typeof data.clientCount === 'number') {
                setServerClientCount(data.clientCount);
              }

              const sfuActive = await sfuConnectPromise;
              if (sfuActive || liveKitRoomRef.current) return;
              // Never wait on camera/mic getUserMedia here: send WebRTC offers IMMEDIATELY in parallel!
              await Promise.race([rtcConfigPromise.catch(() => null), new Promise((r) => setTimeout(r, 200))]);

              // Close any stale peer connections before creating fresh ones for reconnected room-state
              peerConnectionsRef.current.forEach((pc) => pc.close());
              peerConnectionsRef.current.clear();
              remoteStreamsMapRef.current.clear();
              pendingIceRef.current.clear();
              webrtcAudioFlowingRef.current.clear();
              inboundAudioBytesRef.current.clear();
              setWebrtcAudioVerified(false);

              const existing: any[] = data.existingPeers || [];
              existing.forEach((p) => {
                if (typeof p.seatNumber === 'number') peerSeatMapRef.current.set(p.peerId, p.seatNumber);
              });
              setRemotePeers(
                existing.map((p) => ({
                  peerId: p.peerId,
                  userName: p.userName,
                  baptismalName: p.baptismalName || p.userName,
                  role: p.role,
                  stream: null,
                  relayFrame: null,
                  connectionState: 'connecting',
                  isMicOn: Boolean(p.isMicOn),
                  isVideoOn: Boolean(p.isVideoOn),
                  isHandRaised: Boolean(p.isHandRaised),
                  isScreenSharing: Boolean(p.isScreenSharing),
                  onStage: p.onStage !== false,
                  seatNumber: typeof p.seatNumber === 'number' ? p.seatNumber : null,
                }))
              );

              await Promise.all(
                existing.map(async (p) => {
                  try {
                    const pc = createPeerConnection(p.peerId);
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
                        roomId: ROOM_ID,
                        targetPeerId: p.peerId,
                        signal: { sdp: tunedOffer },
                      })
                    );
                  } catch {}
                })
              );
            } else if (data.type === 'peer-joined' && data.peer) {
              if (typeof data.clientCount === 'number') setServerClientCount(data.clientCount);
              if (data.broadcastMode && !liveKitRoomRef.current) setBroadcastMode(data.broadcastMode);
              if (liveKitRoomRef.current) return;

              const p = data.peer;
              if (p.peerId === selfPeerIdRef.current) return;
              if (typeof p.seatNumber === 'number') peerSeatMapRef.current.set(p.peerId, p.seatNumber);
              setWebrtcAudioVerified(false);

              if (data.broadcastMode === 'stage-broadcast' && !p.onStage && p.role !== 'priest') {
                setRemotePeers((prev) => {
                  if (prev.some((x) => x.peerId === p.peerId)) return prev;
                  return [
                    ...prev,
                    {
                      peerId: p.peerId,
                      userName: p.userName,
                      baptismalName: p.baptismalName || p.userName,
                      role: p.role,
                      stream: null,
                      relayFrame: null,
                      connectionState: 'listener',
                      isMicOn: false,
                      isVideoOn: false,
                      isHandRaised: false,
                      isScreenSharing: false,
                      onStage: false,
                      seatNumber: typeof p.seatNumber === 'number' ? p.seatNumber : null,
                    },
                  ];
                });
                return;
              }

              setRemotePeers((prev) => {
                if (prev.some((x) => x.peerId === p.peerId)) return prev;
                return [
                  ...prev,
                  {
                    peerId: p.peerId,
                    userName: p.userName,
                    baptismalName: p.baptismalName || p.userName,
                    role: p.role,
                    stream: null,
                    relayFrame: null,
                    connectionState: 'connecting',
                    isMicOn: Boolean(p.isMicOn),
                    isVideoOn: Boolean(p.isVideoOn),
                    isHandRaised: Boolean(p.isHandRaised),
                    isScreenSharing: Boolean(p.isScreenSharing),
                    onStage: p.onStage !== false,
                    seatNumber: typeof p.seatNumber === 'number' ? p.seatNumber : null,
                  },
                ];
              });
            } else if (data.type === 'webrtc-signal' && data.signal && data.senderPeerId) {
              const sfuActive = await sfuConnectPromise;
              if (sfuActive || liveKitRoomRef.current) return;
              const senderId = data.senderPeerId;
              if (senderId === selfPeerIdRef.current) return;

              // Guarantee sender tile exists even if signal arrived ahead of peer-joined
              setRemotePeers((prev) => {
                if (prev.some((x) => x.peerId === senderId)) return prev;
                return [
                  ...prev,
                  {
                    peerId: senderId,
                    userName: data.senderName || 'ተሳታፊ',
                    baptismalName: data.senderName || 'ተሳታፊ',
                    role: data.senderRole || 'child',
                    stream: null,
                    relayFrame: null,
                    connectionState: 'connecting',
                    isMicOn: true,
                    isVideoOn: true,
                    isHandRaised: false,
                    isScreenSharing: false,
                    onStage: data.senderOnStage !== false,
                    seatNumber: typeof data.senderSeatNumber === 'number' ? data.senderSeatNumber : null,
                  },
                ];
              });

              const pc = createPeerConnection(senderId);
              const { signal } = data;

              if (signal.sdp) {
                const isOffer = signal.sdp.type === 'offer';
                const polite = selfPeerIdRef.current < senderId;
                if (isOffer && pc.signalingState !== 'stable') {
                  if (!polite) return;
                  await Promise.all([
                    pc.setLocalDescription({ type: 'rollback' }),
                    pc.setRemoteDescription(new RTCSessionDescription(signal.sdp)),
                  ]);
                } else {
                  await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
                }
                await flushIceCandidates(senderId, pc);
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
                      roomId: ROOM_ID,
                      targetPeerId: senderId,
                      signal: { sdp: tunedAnswer },
                    })
                  );
                }
              } else if (signal.candidate) {
                if (pc.remoteDescription && pc.remoteDescription.type) {
                  await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
                } else {
                  const q = pendingIceRef.current.get(senderId) || [];
                  q.push(signal.candidate);
                  pendingIceRef.current.set(senderId, q);
                }
              }
            } else if (data.type === 'self-seat-updated') {
              if (typeof data.seatNumber === 'number' || data.seatNumber === null) {
                setSelfSeatNumber(data.seatNumber);
              }
            } else if (data.type === 'peer-media-state') {
              if (typeof data.seatNumber === 'number') {
                peerSeatMapRef.current.set(data.peerId, data.seatNumber);
              }
              setRemotePeers((prev) =>
                prev.map((p) =>
                  p.peerId === data.peerId
                    ? {
                        ...p,
                        isMicOn: data.isMicOn,
                        isVideoOn: data.isVideoOn,
                        relayFrame: data.isVideoOn === false ? null : p.relayFrame,
                        isHandRaised: data.isHandRaised,
                        isScreenSharing: data.isScreenSharing,
                        onStage: data.onStage,
                        seatNumber: data.seatNumber !== undefined ? data.seatNumber : p.seatNumber,
                      }
                    : p
                )
              );
            } else if (data.type === 'stage-updated') {
              if (data.peerId === selfPeerIdRef.current) {
                setSelfOnStage(Boolean(data.onStage));
                if (!data.onStage) {
                  setIsMicOn(false);
                  localStreamRef.current?.getAudioTracks().forEach((t) => {
                    t.enabled = false;
                  });
                  liveKitRoomRef.current?.localParticipant?.audioTrackPublications?.forEach((pub: any) => {
                    pub.mute?.().catch(() => {});
                  });
                }
              } else {
                setRemotePeers((prev) =>
                  prev.map((p) => (p.peerId === data.peerId ? { ...p, onStage: Boolean(data.onStage) } : p))
                );
              }
            } else if (data.type === 'peer-left') {
              if (typeof data.clientCount === 'number') setServerClientCount(data.clientCount);
              if (liveKitRoomRef.current) return;
              const pc = peerConnectionsRef.current.get(data.peerId);
              if (pc) {
                pc.close();
                peerConnectionsRef.current.delete(data.peerId);
              }
              remoteStreamsMapRef.current.delete(data.peerId);
              pendingIceRef.current.delete(data.peerId);
              webrtcAudioFlowingRef.current.delete(data.peerId);
              inboundAudioBytesRef.current.delete(data.peerId);
              peerSeatMapRef.current.delete(data.peerId);
              setRemotePeers((prev) => prev.filter((p) => p.peerId !== data.peerId));
            } else if (data.type === 'assembly-chat-message') {
              setChatMessages((prev) => [
                ...prev,
                {
                  id: data.id || Date.now().toString(),
                  sender: data.sender,
                  text: data.text,
                  time: data.time,
                  isPriest: data.isPriest,
                },
              ]);
            } else if (data.type === 'assembly-reaction-broadcast') {
              triggerReaction(data.emoji, data.sender);
            } else if (data.type === 'force-mute') {
              setIsMicOn(false);
              localStreamRef.current?.getAudioTracks().forEach((t) => {
                t.enabled = false;
              });
              liveKitRoomRef.current?.localParticipant?.audioTrackPublications?.forEach((pub: any) => {
                pub.mute?.().catch(() => {});
              });
            }
          } catch (err) {
            console.warn('WS message handle error:', err);
          }
        };
      };

      connectWebSocket();

      return () => {
        if (reconnectTimer) clearTimeout(reconnectTimer);
        if (keepaliveTimer) clearInterval(keepaliveTimer);
        if (diagTimer) clearTimeout(diagTimer);
      };
    };

    let cleanupWsTimers: (() => void) | undefined;
    boot().then((fn) => {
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
      peerConnectionsRef.current.forEach((pc) => pc.close());
      peerConnectionsRef.current.clear();
      remoteStreamsMapRef.current.clear();
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      try {
        micAnalyserSourceRef.current?.disconnect();
        analyserRef.current?.disconnect();
      } catch {}
      micAnalyserSourceRef.current = null;
      analyserRef.current = null;
      audioContextRef.current = null;
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
      }
      stopSpiritualHymn();
    };
  }, [createPeerConnection, triggerReaction, user.id, user.fullName, user.baptismalName, user.role, wsReconnectNonce]);

  // Firestore abat_messages real-time chat sync (complements live WebSocket chat)
  useEffect(() => {
    let unsubMessages: (() => void) | undefined;
    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      unsubMessages?.();
      unsubMessages = undefined;
      if (!fbUser || !fbUser.emailVerified) return;

      unsubMessages = subscribeAbatRoomMessages(
        ROOM_ID,
        (fsMessages) => {
          setChatMessages((prev) => {
            const seen = new Set<string>();
            const merged: ChatMessage[] = [];
            for (const m of fsMessages) {
              const key = `${m.senderName}::${m.timeLabel}::${m.text}`;
              seen.add(key);
              merged.push({
                id: m.id,
                sender: m.senderName,
                text: m.text,
                time: m.timeLabel,
                isPriest: m.isPriest,
              });
            }
            for (const p of prev) {
              const key = `${p.sender}::${p.time}::${p.text}`;
              if (!seen.has(key)) {
                seen.add(key);
                merged.push(p);
              }
            }
            return merged;
          });
        },
        (err) => console.warn('abat_messages sync notice:', err.message)
      );
    });
    return () => {
      unsubMessages?.();
      unsubAuth();
    };
  }, [ROOM_ID]);

  // Firestore abat_rooms metadata sync when authenticated via Google
  useEffect(() => {
    if (!auth.currentUser || !auth.currentUser.emailVerified) return;
    syncAbatRoomMetadata({
      roomId: ROOM_ID,
      title: 'የቀጥታ ዙም ጉባኤ (Assembly Hall)',
      roomType: 'assembly',
      status: 'live',
      visibility: 'community',
      qualityPreset: videoQuality === '1080p' ? '1080p' : videoQuality === '720p' ? '720p' : '360p',
      participantCount: Math.max(1, serverClientCount, 1 + remotePeers.length),
      hostName: user.baptismalName || user.fullName || 'ቀሲስ ሄኖክ',
    }).catch((err) => console.warn('abat_rooms sync notice:', err?.message || err));
  }, [ROOM_ID, videoQuality, serverClientCount, remotePeers.length, user.baptismalName, user.fullName]);

  // Sync expanded/fullscreen state when user presses browser Back/ESC
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Keep local self-view video bound when returning to stage and auto-adapt day/night lighting
  useEffect(() => {
    const stream = screenStreamRef.current || localStreamRef.current;
    if (localVideoRef.current && stream) {
      if (localVideoRef.current.srcObject !== stream) {
        localVideoRef.current.srcObject = stream;
      }
      localVideoRef.current.play().catch(() => {});
    }
    if (lightMode !== 'auto' || (!isVideoOn && !isScreenSharing)) return;
    const poll = window.setInterval(() => {
      const luma = sampleElementBrightness(localVideoRef.current);
      if (luma !== null) {
        setLocalDetectedLight((prev) => classifyBrightness(luma, prev));
      }
    }, 1100);
    return () => clearInterval(poll);
  }, [focusedStageId, isVideoOn, isScreenSharing, lightMode]);

  // Global mobile touch/pointer/click listener so AudioContext & <audio> unlock reliably on iOS/Android
  useEffect(() => {
    const onUserGesture = () => {
      unlockRemoteAudio();
    };
    window.addEventListener('pointerdown', onUserGesture, { passive: true, capture: true });
    window.addEventListener('touchend', onUserGesture, { passive: true, capture: true });
    window.addEventListener('click', onUserGesture, { passive: true, capture: true });
    window.addEventListener('keydown', onUserGesture, { passive: true, capture: true });
    return () => {
      window.removeEventListener('pointerdown', onUserGesture, true);
      window.removeEventListener('touchend', onUserGesture, true);
      window.removeEventListener('click', onUserGesture, true);
      window.removeEventListener('keydown', onUserGesture, true);
    };
  }, [unlockRemoteAudio]);

  // Instant Dual-Path Audio Continuity: WS audio starts immediately with 0ms wait and hands off only after WebRTC audio is verified
  useEffect(() => {
    const activeStagePeers = remotePeers.filter((p) => p.onStage !== false || p.role === 'priest');
    if (activeStagePeers.length === 0 || liveKitRoomRef.current || liveKitActive) {
      setWsRelayActive(false);
      setVideoRelayForced(false);
      setAudioRelayForced(false);
      setWebrtcAudioVerified(false);
      return;
    }

    const anyFailedOrDisconnected = activeStagePeers.some(
      (p) => p.connectionState === 'failed' || p.connectionState === 'disconnected'
    );
    const allWebRtcConnected = activeStagePeers.every(
      (p) => p.connectionState === 'connected' || p.connectionState === 'completed'
    );

    if (anyFailedOrDisconnected || !allWebRtcConnected || !webrtcAudioVerified) {
      setWsRelayActive(true);
      return;
    }

    // Both WebRTC ICE AND actual RTP audio flow are verified — settle 900ms overlap then switch exclusively to WebRTC
    const settleTimer = window.setTimeout(() => {
      setWsRelayActive(false);
    }, 900);
    return () => clearTimeout(settleTimer);
  }, [remotePeers, liveKitActive, webrtcAudioVerified]);

  // Continuous RTP Stats & Adaptive Network Monitor (every 600ms):
  // Verifies bidirectional WebRTC audio flow, dynamically adapts video/Opus to protect voice on weak networks, and triggers ADPCM relay if UDP stalls.
  useEffect(() => {
    const activeStagePeers = remotePeers.filter((p) => p.onStage !== false || p.role === 'priest');
    if (activeStagePeers.length === 0 || !wsConnected || liveKitRoomRef.current || liveKitActive) return;

    const inspectMediaStats = async () => {
      if (liveKitRoomRef.current || liveKitActiveRef.current) return;
      const peersNow = remotePeersRef.current.filter((p) => p.onStage !== false || p.role === 'priest');
      if (peersNow.length === 0) return;

      let allPeersAudioVerified = true;
      let worstRttMs: number | null = null;
      let worstLossPct = 0;

      for (const peer of peersNow) {
        const isConn = peer.connectionState === 'connected' || peer.connectionState === 'completed';
        if (!isConn) {
          allPeersAudioVerified = false;
          continue;
        }

        const hasFrames = webrtcVideoHealthRef.current.get(peer.peerId) === true;
        if (!voiceOnlyModeRef.current && !hasFrames && peer.isVideoOn !== false && wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: 'request-video-relay',
              roomId: ROOM_ID,
              targetPeerId: peer.peerId,
            })
          );
        }

        const pc = peerConnectionsRef.current.get(peer.peerId);
        if (!pc) {
          allPeersAudioVerified = false;
          continue;
        }
        try {
          applyReceiverPlayoutHint(pc, networkTierRef.current);
          const qStats = await extractPcQualityStats(pc);
          if (qStats.rttMs !== null) {
            worstRttMs = worstRttMs === null ? qStats.rttMs : Math.max(worstRttMs, qStats.rttMs);
          }
          worstLossPct = Math.max(worstLossPct, qStats.lossPct);

          const hasUnmutedTrack = Boolean(
            peer.stream?.getAudioTracks().some((t) => t.readyState === 'live' && !t.muted)
          );
          const prev = inboundAudioBytesRef.current.get(peer.peerId) || { bytes: 0, stalledChecks: 0 };
          const wasFlowing = webrtcAudioFlowingRef.current.get(peer.peerId) === true;

          if (qStats.inboundAudioBytes > prev.bytes && hasUnmutedTrack) {
            webrtcAudioFlowingRef.current.set(peer.peerId, true);
            inboundAudioBytesRef.current.set(peer.peerId, { bytes: qStats.inboundAudioBytes, stalledChecks: 0 });
          } else {
            const nextStalls = prev.stalledChecks + 1;
            inboundAudioBytesRef.current.set(peer.peerId, { bytes: qStats.inboundAudioBytes, stalledChecks: nextStalls });
            const confirmedBroken = qStats.inboundAudioBytes === 0 || !wasFlowing || nextStalls >= 2;
            if (peer.isMicOn && confirmedBroken) {
              allPeersAudioVerified = false;
              webrtcAudioFlowingRef.current.set(peer.peerId, false);
              if (wsRef.current?.readyState === WebSocket.OPEN) {
                wsRef.current.send(
                  JSON.stringify({
                    type: 'request-audio-relay',
                    roomId: ROOM_ID,
                    targetPeerId: peer.peerId,
                  })
                );
              }
            }
          }

          if (isMicOnRef.current) {
            if (!qStats.outboundAudioFound || qStats.outboundAudioPackets === 0) {
              allPeersAudioVerified = false;
              setAudioRelayForced(true);
            }
          }

          if (isVideoOnRef.current && !voiceOnlyModeRef.current) {
            if (!qStats.outboundVideoFound || qStats.outboundVideoFrames === 0) {
              setVideoRelayForced(true);
            }
          }
        } catch {
          allPeersAudioVerified = false;
        }
      }

      if (worstRttMs !== null) {
        setLiveRttMs(worstRttMs);
      }
      const computedTier = classifyLiveNetworkTier({
        rttMs: worstRttMs,
        lossPct: worstLossPct,
        wsRttMs: wsRttMsRef.current,
      });
      if (computedTier !== networkTierRef.current) {
        setNetworkTier(computedTier);
        syncAllConnectionsQoS(computedTier, videoQualityRef.current, voiceOnlyModeRef.current);
      }

      setWebrtcAudioVerified(allPeersAudioVerified);
    };

    const initialTimer = window.setTimeout(inspectMediaStats, 300);
    const intervalTimer = window.setInterval(inspectMediaStats, 600);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
    };
  }, [remotePeers.length, wsConnected, liveKitActive, syncAllConnectionsQoS]);

  // Run WebSocket Media Sender whenever full WS Relay OR Video/Audio Relay Fallback is active (disabled whenever LiveKit is active)
  useEffect(() => {
    const needsSender =
      (wsRelayActive || videoRelayForced || audioRelayForced) &&
      wsConnected &&
      selfOnStage &&
      !liveKitRoomRef.current &&
      !liveKitActive;
    if (!needsSender) {
      wsMediaSenderRef.current?.stop();
      wsMediaSenderRef.current = null;
      return;
    }

    const sender = new WsMediaSender({
      roomId: ROOM_ID,
      getWs: () => wsRef.current,
      getVideoElement: () => localVideoRef.current,
      getLocalStream: () => screenStreamRef.current || localStreamRef.current,
      isVideoEnabled: () => isVideoOnRef.current && !voiceOnlyModeRef.current,
      isMicEnabled: () => isMicOnRef.current,
      getNetworkTier: () => (voiceOnlyModeRef.current ? 'weak' : networkTierRef.current),
      isVoiceOnlyMode: () => voiceOnlyModeRef.current,
      shouldSendVideo: () =>
        !voiceOnlyModeRef.current &&
        !liveKitRoomRef.current &&
        !liveKitActiveRef.current &&
        isVideoOnRef.current &&
        (videoRelayForcedRef.current ||
          (wsRelayActiveRef.current &&
            remotePeersRef.current.some(
              (p) => (p.onStage !== false || p.role === 'priest') && webrtcVideoHealthRef.current.get(p.peerId) !== true
            ))),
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
  }, [wsRelayActive, videoRelayForced, audioRelayForced, wsConnected, selfOnStage, liveKitActive]);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages]);

  const broadcastMediaState = (
    overrides: Partial<{
      isMicOn: boolean;
      isVideoOn: boolean;
      isHandRaised: boolean;
      isScreenSharing: boolean;
      seatNumber: number | null;
    }>
  ) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'room-media-state',
          isMicOn: overrides.isMicOn ?? isMicOnRef.current,
          isVideoOn: overrides.isVideoOn ?? isVideoOnRef.current,
          isHandRaised: overrides.isHandRaised ?? isHandRaisedRef.current,
          isScreenSharing: overrides.isScreenSharing ?? isScreenSharingRef.current,
          ...(overrides.seatNumber !== undefined ? { seatNumber: overrides.seatNumber } : {}),
        })
      );
    }
  };

  const handleSelectSeat = (seatNum: number) => {
    setSelfSeatNumber(seatNum);
    broadcastMediaState({ seatNumber: seatNum });
  };

  const handleChangeQuality = async (nextQuality: VideoQualityPreset) => {
    setVideoQuality(nextQuality);
    syncAllConnectionsQoS(networkTierRef.current, nextQuality, voiceOnlyModeRef.current);
    const videoTrack = localStreamRef.current?.getVideoTracks()[0];
    if (videoTrack) {
      enhanceCameraTrackHardware(videoTrack, lightModeRef.current);
    }
  };

  const handleToggleVoiceOnlyMode = () => {
    unlockRemoteAudio();
    const nextVoiceOnly = !voiceOnlyMode;
    setVoiceOnlyMode(nextVoiceOnly);
    voiceOnlyModeRef.current = nextVoiceOnly;

    const videoTracks = localStreamRef.current?.getVideoTracks() || [];
    if (nextVoiceOnly) {
      videoTracks.forEach((t) => {
        t.enabled = false;
      });
      if (liveKitRoomRef.current?.localParticipant?.videoTrackPublications) {
        liveKitRoomRef.current.localParticipant.videoTrackPublications.forEach((pub: any) => {
          pub.mute?.().catch(() => {});
        });
      }
      isVideoOnRef.current = false;
      setIsVideoOn(false);
      broadcastMediaState({ isVideoOn: false });
    } else {
      videoTracks.forEach((t) => {
        t.enabled = true;
      });
      if (liveKitRoomRef.current?.localParticipant?.videoTrackPublications) {
        liveKitRoomRef.current.localParticipant.videoTrackPublications.forEach((pub: any) => {
          pub.unmute?.().catch(() => {});
        });
      }
      const hasCam = videoTracks.length > 0;
      isVideoOnRef.current = hasCam;
      setIsVideoOn(hasCam);
      broadcastMediaState({ isVideoOn: hasCam });
    }
    syncAllConnectionsQoS(networkTierRef.current, videoQualityRef.current, nextVoiceOnly);
  };

  const handleCycleLightMode = () => {
    const next: VideoLightMode = lightMode === 'auto' ? 'night' : lightMode === 'night' ? 'day' : 'auto';
    setLightMode(next);
    const videoTrack = localStreamRef.current?.getVideoTracks()[0];
    if (videoTrack) {
      enhanceCameraTrackHardware(videoTrack, next);
    }
  };

  const handleRequestCameraPermission = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMediaWarning('ብራውዘርዎ ካሜራ አይደግፍም ወይም HTTPS ግንኙነት ያስፈልጋል።');
      return;
    }
    setRequestingMedia(true);
    try {
      const spec = QUALITY_MAP[videoQuality];
      const hdAudio = getVoiceOptimizedAudioConstraints();
      const candidates: MediaStreamConstraints[] = [
        {
          video: {
            facingMode,
            width: { ideal: networkTierRef.current === 'weak' ? 426 : spec.width, min: 240 },
            height: { ideal: networkTierRef.current === 'weak' ? 240 : spec.height, min: 180 },
            frameRate: { ideal: networkTierRef.current === 'weak' ? 15 : videoQuality === '360p' ? 24 : 30, max: 30 },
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
        const name = lastErr?.name || '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setMediaWarning('ካሜራው በብራውዘር ቅንብር ተከልክሏል። ከላይ ያለውን 🔒 (Site Settings) ነክተው Camera → Allow ያድርጉና «ካሜራ ፍቀድ» ይጫኑ።');
        } else if (name === 'NotReadableError') {
          setMediaWarning('ካሜራው በሌላ አፕ (ለምሳሌ Zoom/WhatsApp) እየተጠቀመ ነው፤ እሱን ዘግተው እንደገና ይሞክሩ።');
        } else {
          setMediaWarning('ካሜራ መክፈት አልተቻለም። እባክዎ የስልክዎን ካሜራ ፍቃድ ያረጋግጡ።');
        }
        return;
      }

      // Preserve/stop old tracks cleanly and attach new tracks
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      localStreamRef.current = stream;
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
      setMediaWarning(null);
      if (hasVideo) {
        enhanceCameraTrackHardware(stream.getVideoTracks()[0], lightModeRef.current);
      }

      // Push/replace new tracks on LiveKit if connected (without opening P2P/WS relay)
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
                if (pub?.track?.sender) applySenderPriority(pub.track.sender, 'audio', videoQuality);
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
                    videoEncoding: {
                      maxBitrate: spec.maxBitrate,
                      maxFramerate: videoQuality === '360p' ? 24 : 30,
                    },
                    degradationPreference: 'maintain-framerate',
                  })
                  .catch(() => null);
                if (pub?.track?.sender) applySenderPriority(pub.track.sender, 'video', videoQuality);
              }
            }
          })
        );
      } else {
        // Push/upgrade transceivers & renegotiate new tracks cleanly across all WebRTC peer connections
        for (const [peerId, pc] of peerConnectionsRef.current.entries()) {
          for (const t of stream.getTracks()) {
            const matchingTransceiver = pc.getTransceivers().find(
              (tr) => tr.sender?.track?.kind === t.kind || tr.receiver?.track?.kind === t.kind
            );
            if (matchingTransceiver) {
              try {
                matchingTransceiver.direction = 'sendrecv';
                await matchingTransceiver.sender.replaceTrack(t);
              } catch {}
            } else {
              pc.addTrack(t, stream);
            }
          }
          await applyStudioEncoderTuning(pc, videoQuality, networkTierRef.current, voiceOnlyModeRef.current);
          if (pc.signalingState === 'stable') {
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
              wsRef.current?.send(
                JSON.stringify({
                  type: 'webrtc-signal',
                  roomId: ROOM_ID,
                  targetPeerId: peerId,
                  signal: { sdp: tunedOffer },
                })
              );
            } catch {}
          } else {
            pendingRenegotiationRef.current.add(peerId);
          }
        }
        wsMediaSenderRef.current?.ensureAudioCapture();
      }

      unlockRemoteAudio();
      broadcastMediaState({ isVideoOn: hasVideo, isMicOn: hasAudio });
    } finally {
      setRequestingMedia(false);
    }
  };

  const handleToggleMic = async () => {
    unlockRemoteAudio();
    const tracks = localStreamRef.current?.getAudioTracks() || [];
    if (tracks.length === 0) {
      await handleRequestCameraPermission();
      return;
    }
    const next = !isMicOn;
    tracks.forEach((t) => {
      t.enabled = next;
    });
    if (liveKitRoomRef.current?.localParticipant?.audioTrackPublications) {
      liveKitRoomRef.current.localParticipant.audioTrackPublications.forEach((pub: any) => {
        if (next) pub.unmute?.().catch(() => {});
        else pub.mute?.().catch(() => {});
      });
    }
    isMicOnRef.current = next;
    setIsMicOn(next);
    if (!next) {
      isSpeakingRef.current = false;
      setIsSpeaking(false);
      if (micBarRef.current) micBarRef.current.style.width = '0%';
    }
    broadcastMediaState({ isMicOn: next });
  };

  const handleToggleVideo = async () => {
    unlockRemoteAudio();
    const tracks = localStreamRef.current?.getVideoTracks() || [];
    if (tracks.length === 0) {
      await handleRequestCameraPermission();
      return;
    }
    const next = !isVideoOn;
    tracks.forEach((t) => {
      t.enabled = next;
    });
    if (liveKitRoomRef.current?.localParticipant?.videoTrackPublications) {
      liveKitRoomRef.current.localParticipant.videoTrackPublications.forEach((pub: any) => {
        if (next) pub.unmute?.().catch(() => {});
        else pub.mute?.().catch(() => {});
      });
    }
    isVideoOnRef.current = next || isScreenSharingRef.current;
    setIsVideoOn(next);
    broadcastMediaState({ isVideoOn: next });
  };

  const handleFlipCamera = async () => {
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    const spec = QUALITY_MAP[videoQuality];
    try {
      const newCamStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: nextFacing,
          width: { ideal: spec.width, min: 320 },
          height: { ideal: spec.height, min: 180 },
          frameRate: { ideal: videoQuality === '360p' ? 24 : 30, max: 30 },
        },
      });
      const newVideoTrack = newCamStream.getVideoTracks()[0];
      const oldVideoTrack = localStreamRef.current?.getVideoTracks()[0];

      if (localStreamRef.current && newVideoTrack) {
        enhanceCameraTrackHardware(newVideoTrack, lightModeRef.current);
        if (oldVideoTrack) {
          localStreamRef.current.removeTrack(oldVideoTrack);
          oldVideoTrack.stop();
        }
        localStreamRef.current.addTrack(newVideoTrack);
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = localStreamRef.current;
        }
        if (liveKitRoomRef.current) {
          const { Track } = await import('livekit-client');
          const existingCamPub = liveKitRoomRef.current.localParticipant.getTrackPublication(Track.Source.Camera);
          if (existingCamPub?.track) {
            await existingCamPub.track.replaceTrack(newVideoTrack, true).catch(() => {});
            if (existingCamPub.track.sender) applySenderPriority(existingCamPub.track.sender, 'video', videoQuality);
          }
        }
        peerConnectionsRef.current.forEach((pc) => {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (sender) sender.replaceTrack(newVideoTrack).catch(() => {});
          applyStudioEncoderTuning(pc, videoQuality);
        });
        setFacingMode(nextFacing);
      }
    } catch {
      alert('ካሜራ መቀያየር አልተቻለም።');
    }
  };

  const handleToggleScreenShare = async () => {
    if (isScreenSharing) {
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
      const camTrack = localStreamRef.current?.getVideoTracks()[0];
      if (camTrack) {
        if (liveKitRoomRef.current) {
          const { Track } = await import('livekit-client');
          const existingCamPub = liveKitRoomRef.current.localParticipant.getTrackPublication(Track.Source.Camera);
          if (existingCamPub?.track) {
            await existingCamPub.track.replaceTrack(camTrack, true).catch(() => {});
          }
        }
        peerConnectionsRef.current.forEach((pc) => {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (sender) sender.replaceTrack(camTrack).catch(() => {});
        });
        if (localVideoRef.current && localStreamRef.current) {
          localVideoRef.current.srcObject = localStreamRef.current;
        }
      }
      setIsScreenSharing(false);
      broadcastMediaState({ isScreenSharing: false });
    } else {
      try {
        const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
        const screenTrack = displayStream.getVideoTracks()[0];
        screenStreamRef.current = displayStream;

        if (liveKitRoomRef.current) {
          const { Track } = await import('livekit-client');
          const existingCamPub = liveKitRoomRef.current.localParticipant.getTrackPublication(Track.Source.Camera);
          if (existingCamPub?.track) {
            await existingCamPub.track.replaceTrack(screenTrack, true).catch(() => {});
          } else {
            await liveKitRoomRef.current.localParticipant
              .publishTrack(screenTrack, { source: Track.Source.ScreenShare, simulcast: true })
              .catch(() => {});
          }
        }
        peerConnectionsRef.current.forEach((pc) => {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (sender) sender.replaceTrack(screenTrack).catch(() => {});
        });
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = displayStream;
        }
        setIsScreenSharing(true);
        broadcastMediaState({ isScreenSharing: true });

        screenTrack.onended = () => {
          setIsScreenSharing(false);
          broadcastMediaState({ isScreenSharing: false });
          const camTrack = localStreamRef.current?.getVideoTracks()[0];
          if (camTrack) {
            if (liveKitRoomRef.current) {
              import('livekit-client').then(({ Track }) => {
                const existingCamPub = liveKitRoomRef.current?.localParticipant?.getTrackPublication(Track.Source.Camera);
                if (existingCamPub?.track) {
                  existingCamPub.track.replaceTrack(camTrack, true).catch(() => {});
                }
              });
            }
            peerConnectionsRef.current.forEach((pc) => {
              const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
              if (sender) sender.replaceTrack(camTrack).catch(() => {});
            });
            if (localVideoRef.current && localStreamRef.current) {
              localVideoRef.current.srcObject = localStreamRef.current;
            }
          }
        };
      } catch {}
    }
  };

  const handleToggleHand = () => {
    const next = !isHandRaised;
    setIsHandRaised(next);
    if (next) {
      playChurchBell();
      triggerReaction('✋', user.baptismalName || user.fullName);
    }
    broadcastMediaState({ isHandRaised: next });
  };

  const handlePromoteStage = (peerId: string, onStage: boolean) => {
    wsRef.current?.send(
      JSON.stringify({
        type: 'stage-control',
        targetPeerId: peerId,
        onStage,
      })
    );
  };

  const handleSendReaction = (emoji: string) => {
    triggerReaction(emoji, effectiveName);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'assembly-reaction',
          roomId: ROOM_ID,
          emoji,
          sender: effectiveName,
        })
      );
    }
  };

  const sendChatText = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const sender = effectiveName;
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'assembly-chat',
          roomId: ROOM_ID,
          sender,
          text: trimmed,
          time,
        })
      );
    }
    if (auth.currentUser && auth.currentUser.emailVerified) {
      sendAbatRoomMessage({
        roomId: ROOM_ID,
        senderName: sender || 'ተሳታፊ',
        isPriest: user.role === 'priest' || user.role === 'admin',
        text: trimmed,
        timeLabel: time,
      }).catch((err) => console.warn('abat_messages send notice:', err?.message || err));
    }
  };

  const handleSendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newChatText.trim()) return;
    sendChatText(newChatText);
    setNewChatText('');
  };

  const handleCopyInviteLink = () => {
    navigator.clipboard?.writeText(window.location.origin);
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2500);
  };

  const handleToggleFullscreen = () => {
    if (!document.fullscreenElement) {
      const target = stageBoxRef.current || meetingContainerRef.current;
      target?.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  const stageRemotePeers = remotePeers.filter((p) => p.onStage !== false || p.role === 'priest' || p.stream !== null || Boolean(p.relayFrame));
  const totalLiveParticipants = Math.max(serverClientCount, 1 + remotePeers.length);

  useEffect(() => {
    onLiveCountChange?.(totalLiveParticipants);
  }, [totalLiveParticipants, onLiveCountChange]);

  // Assign deterministic 1..24 seats for all participants so nobody overlaps
  type SeatOccupant =
    | { kind: 'self'; seat: number }
    | { kind: 'peer'; seat: number; peer: RemotePeer };

  const seatAssignments = new Map<number, SeatOccupant>();
  const usedSeats = new Set<number>();

  // Assign remote peers that have explicit valid server seatNumbers first
  const unassignedPeers: RemotePeer[] = [];
  for (const peer of remotePeers) {
    if (typeof peer.seatNumber === 'number' && peer.seatNumber >= 1 && peer.seatNumber <= 24 && !usedSeats.has(peer.seatNumber)) {
      usedSeats.add(peer.seatNumber);
      seatAssignments.set(peer.seatNumber, { kind: 'peer', seat: peer.seatNumber, peer });
    } else {
      unassignedPeers.push(peer);
    }
  }

  // Place local self into chosen seat or first available seat
  let resolvedSelfSeat: number | null = null;
  if (typeof selfSeatNumber === 'number' && selfSeatNumber >= 1 && selfSeatNumber <= 24 && !usedSeats.has(selfSeatNumber)) {
    resolvedSelfSeat = selfSeatNumber;
  } else {
    for (let s = 1; s <= 24; s++) {
      if (!usedSeats.has(s)) {
        resolvedSelfSeat = s;
        break;
      }
    }
  }
  if (resolvedSelfSeat !== null) {
    usedSeats.add(resolvedSelfSeat);
    seatAssignments.set(resolvedSelfSeat, { kind: 'self', seat: resolvedSelfSeat });
  }

  // Place any remaining peers (e.g. LiveKit peers without WS seat sync yet) into open seats
  for (const peer of unassignedPeers) {
    for (let s = 1; s <= 24; s++) {
      if (!usedSeats.has(s)) {
        usedSeats.add(s);
        seatAssignments.set(s, { kind: 'peer', seat: s, peer });
        break;
      }
    }
  }

  const occupiedSeatCount = seatAssignments.size;

  // Determine who displays in the Main Video Stage window
  const priestPeer = stageRemotePeers.find((p) => p.role === 'priest') || null;
  const activeStagePeer: RemotePeer | null =
    focusedStageId === 'self'
      ? null
      : focusedStageId
      ? remotePeers.find((p) => p.peerId === focusedStageId) || priestPeer || stageRemotePeers[0] || null
      : priestPeer || stageRemotePeers[0] || null;
  const activeStageIsSelf = !activeStagePeer;
  const activeStageSeat = activeStageIsSelf
    ? resolvedSelfSeat
    : Array.from(seatAssignments.values()).find((o) => o.kind === 'peer' && o.peer.peerId === activeStagePeer?.peerId)?.seat ?? null;

  const anyPeerAudioBlocked = audioBlocked || Object.values(rtcAudioBlockedPeers).some(Boolean);
  const reactionEmojis = ['❤️', '🔥', '👏', '👑', '💎', '🕊️', '🇪🇹'];

  return (
    <div
      ref={meetingContainerRef}
      className="max-w-5xl mx-auto px-3 sm:px-5 pt-3 pb-4 space-y-4"
    >
      <VideoEnhancerFilters />

      {/* Persistent audio mounts for all connected remote peers (never unmounted when switching stage/seats) */}
      {remotePeers.map((peer) => (
        <PeerAudioMount
          key={peer.peerId}
          peer={peer}
          isGlobalAudioMuted={isGlobalAudioMuted}
          onBlockedStateChange={handleAudioBlockedStateChange}
        />
      ))}

      {/* Diagnostic / Audio Unlock / Mic-Cam Permission Prompts */}
      {wsDiagnostic && (
        <div className="p-3 rounded-xl bg-red-950/85 border border-red-600/70 text-xs text-red-100 font-bold flex flex-wrap items-center justify-between gap-2.5 shadow-lg">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{wsDiagnostic}</span>
          </div>
          <button
            type="button"
            onClick={() => setWsReconnectNonce((n) => n + 1)}
            className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-stone-950 text-xs font-extrabold transition shrink-0"
          >
            እንደገና አገናኝ
          </button>
        </div>
      )}

      {anyPeerAudioBlocked && !isGlobalAudioMuted && (
        <div className="p-3 rounded-xl bg-emerald-950/90 border border-emerald-500 text-xs text-emerald-100 font-extrabold flex flex-wrap items-center justify-between gap-2.5 shadow-lg">
          <span>🔊 የሌሎችን ድምፅ ለመስማት የብራውዘሩን ድምፅ አንዴ ይክፈቱ</span>
          <button
            type="button"
            onClick={unlockRemoteAudio}
            className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-stone-950 font-extrabold text-xs transition"
          >
            ድምፅ ክፈት (Unmute)
          </button>
        </div>
      )}

      {mediaWarning && (
        <div className="p-3 rounded-xl bg-amber-950/80 border border-amber-600/70 text-xs text-amber-100 font-bold flex flex-wrap items-center justify-between gap-2.5 shadow-lg">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{mediaWarning}</span>
          </div>
          <button
            type="button"
            onClick={handleRequestCameraPermission}
            disabled={requestingMedia}
            className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 border border-emerald-400 text-white text-xs font-extrabold inline-flex items-center gap-1.5 transition shrink-0"
          >
            <Video className="w-3.5 h-3.5" />
            <span>{requestingMedia ? 'በመፍቀድ ላይ...' : 'ካሜራና ማይክ ፍቀድ / ክፈት'}</span>
          </button>
        </div>
      )}

      {!selfOnStage && (
        <div className="p-2.5 rounded-xl bg-[#111622] border border-amber-500/40 text-xs text-amber-200 font-bold flex items-center justify-between gap-2">
          <span>ጉባኤውን በተመልካችነት እየተከታተሉ ነው። ለመናገር የእጅ ምልክቱን ይጫኑ።</span>
        </div>
      )}

      {/* Floating Animated Reactions */}
      {floatingReactions.length > 0 && (
        <div className="relative overflow-visible pointer-events-none">
          {floatingReactions.map((r) => (
            <div
              key={r.id}
              className="fixed bottom-28 pointer-events-none z-50 flex items-center gap-1.5 animate-bounce"
              style={{ left: `${r.x}%` }}
            >
              <span className="text-3xl filter drop-shadow-lg">{r.emoji}</span>
              <span className="text-[11px] font-bold bg-[#0B0F17]/95 text-amber-200 px-2 py-0.5 rounded border border-amber-500/40">
                {r.sender}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* 1. MAIN VIDEO STAGE CARD (Matches Reference Screenshot 2) */}
      <section className="rounded-2xl bg-[#0D111A] border border-amber-500/40 p-3.5 sm:p-5 space-y-3.5 shadow-2xl">
        {/* Stage Title Row */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-1.5 h-6 rounded-full bg-amber-500 shrink-0" />
            <h2 className="text-base sm:text-xl font-heading font-extrabold text-amber-400 leading-snug">
              የቀሲስ ሄኖክ የቀጥታ ቪዲዮ ጉባኤ
            </h2>
          </div>

          <div className="hidden sm:flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => {
                const nextMuted = !isGlobalAudioMuted;
                setIsGlobalAudioMuted(nextMuted);
                if (!nextMuted) unlockRemoteAudio();
              }}
              className={`px-2.5 py-1.5 rounded-lg border font-bold inline-flex items-center gap-1.5 transition ${
                isGlobalAudioMuted
                  ? 'bg-red-950/80 border-red-600/70 text-red-200'
                  : 'bg-[#131926] border-slate-700/70 text-slate-200 hover:border-amber-500/50'
              }`}
              title={isGlobalAudioMuted ? 'የተሳታፊዎችን ድምፅ ክፈት' : 'የተሳታፊዎችን ድምፅ ዝጋ'}
            >
              {isGlobalAudioMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5 text-amber-400" />}
              <span>{isGlobalAudioMuted ? 'ድምፅ ዝግ ነው' : 'ድምፅ ክፍት ነው'}</span>
            </button>

            <button
              type="button"
              onClick={handleCopyInviteLink}
              className="px-2.5 py-1.5 rounded-lg bg-[#131926] hover:bg-[#192133] border border-slate-700/70 text-amber-300 font-bold inline-flex items-center gap-1.5 transition"
            >
              {linkCopied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{linkCopied ? 'ተቀድቷል' : 'ሊንክ ቅዳ'}</span>
            </button>
          </div>
        </div>

        {/* Media Controls Toolbar (Expand, Zoom - 100% + 100%, Auto HD, Layers, Hand, Chevron) */}
        <div className="space-y-2 relative">
          <div className="flex flex-wrap items-center gap-2">
            {/* Amber Fullscreen / Expand Button */}
            <button
              type="button"
              onClick={handleToggleFullscreen}
              title={isFullscreen ? 'ሙሉ ስክሪን ዝጋ' : 'ሙሉ ስክሪን ክፈት'}
              className="w-10 h-10 rounded-xl bg-amber-500 hover:bg-amber-400 text-stone-950 flex items-center justify-center shadow-lg transition shrink-0"
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>

            {/* Zoom Scale Control Pill (- 100% + 100%) */}
            <div className="inline-flex items-center gap-2 sm:gap-2.5 px-3 py-1.5 rounded-full bg-[#131926] border border-slate-700/70 text-xs font-bold">
              <button
                type="button"
                onClick={() => setVideoZoomPct((z) => Math.max(50, z - 25))}
                title="አሳንስ (Zoom Out)"
                className="inline-flex items-center gap-0.5 text-slate-200 hover:text-amber-400 p-0.5 transition"
              >
                <ZoomOut className="w-4 h-4" />
                <span>-</span>
              </button>
              <span className="text-amber-400 tabular-nums min-w-[38px] text-center">{videoZoomPct}%</span>
              <button
                type="button"
                onClick={() => setVideoZoomPct((z) => Math.min(200, z + 25))}
                title="አጉላ (Zoom In)"
                className="inline-flex items-center gap-0.5 text-slate-200 hover:text-amber-400 p-0.5 transition"
              >
                <ZoomIn className="w-4 h-4" />
                <span>+</span>
              </button>
              <button
                type="button"
                onClick={() => setVideoZoomPct(100)}
                title="ወደ 100% መልስ"
                className="text-slate-100 hover:text-amber-300 tabular-nums pl-2 border-l border-slate-700/80 transition"
              >
                100%
              </button>
            </div>

            {/* Auto HD / Day-Night Clarity Button */}
            <button
              type="button"
              onClick={handleCycleLightMode}
              title="የቀንና የሌሊት የቪዲዮ ብርሃን ማሻሻያ"
              className={`h-10 px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 transition ${
                lightMode === 'night' || (lightMode === 'auto' && localDetectedLight === 'dark')
                  ? 'bg-indigo-950/70 border-indigo-500/60 text-indigo-200'
                  : lightMode === 'day'
                  ? 'bg-amber-950/70 border-amber-500/60 text-amber-200'
                  : 'bg-emerald-950/60 border-emerald-600/60 text-emerald-300'
              }`}
            >
              {lightMode === 'night' ? (
                <Moon className="w-3.5 h-3.5 text-indigo-300" />
              ) : lightMode === 'day' ? (
                <Sun className="w-3.5 h-3.5 text-amber-300" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-emerald-300" />
              )}
              <span className="whitespace-nowrap">
                {lightMode === 'night' ? 'Night+' : lightMode === 'day' ? 'Day HD' : 'Auto HD'}
              </span>
            </button>

            {/* Quality & Tools Menu Button */}
            <button
              type="button"
              onClick={() => setShowQualityMenu((v) => !v)}
              title="የቪዲዮ ጥራት እና ተጨማሪ"
              className={`w-10 h-10 rounded-xl border flex items-center justify-center transition ${
                showQualityMenu
                  ? 'bg-amber-950/80 border-amber-500 text-amber-300'
                  : 'bg-[#131926] border-slate-700/70 text-slate-200 hover:border-amber-500/50'
              }`}
            >
              <Layers className="w-4 h-4" />
            </button>

            {/* Low-Bandwidth / Voice-First Toggle & Live Network Speed */}
            <button
              type="button"
              onClick={handleToggleVoiceOnlyMode}
              title="በጣም ደካማ ኔትወርክ ላይ ቪዲዮን በማቆም ድምፅ ብቻ በፍጥነት እንዲደርስ ያደርጋል"
              className={`h-10 px-3 rounded-xl border text-xs font-extrabold inline-flex items-center gap-1.5 transition ${
                voiceOnlyMode
                  ? 'bg-emerald-600 border-emerald-400 text-stone-950 shadow-lg'
                  : networkTier === 'weak'
                  ? 'bg-amber-950/80 border-amber-500/70 text-amber-200'
                  : 'bg-[#131926] border-slate-700/70 text-slate-200 hover:border-emerald-500/60'
              }`}
            >
              <Zap className={`w-3.5 h-3.5 ${voiceOnlyMode ? 'text-stone-950' : networkTier === 'weak' ? 'text-amber-400' : 'text-emerald-400'}`} />
              <span className="whitespace-nowrap">
                {voiceOnlyMode ? 'ድምፅ ብቻ (በርቷል)' : 'ደካማ ኔት (ድምፅ)'}
              </span>
              {liveRttMs !== null && (
                <span
                  className={`hidden sm:inline font-mono text-[10px] px-1.5 py-0.5 rounded ${
                    voiceOnlyMode
                      ? 'bg-stone-950/20 text-stone-950'
                      : networkTier === 'weak'
                      ? 'bg-red-950/80 text-red-200'
                      : networkTier === 'moderate'
                      ? 'bg-amber-950/80 text-amber-200'
                      : 'bg-emerald-950/80 text-emerald-300'
                  }`}
                >
                  {liveRttMs}ms
                </span>
              )}
            </button>

            {/* Raise Hand Button */}
            <button
              type="button"
              onClick={handleToggleHand}
              title={isHandRaised ? 'እጅ አውርድ' : 'እጅ አውጣ'}
              className={`w-10 h-10 rounded-xl border flex items-center justify-center transition ${
                isHandRaised
                  ? 'bg-amber-500 border-amber-300 text-stone-950 animate-bounce'
                  : 'bg-[#131926] border-slate-700/70 text-slate-200 hover:border-amber-500/50'
              }`}
            >
              <Hand className="w-4 h-4" />
            </button>

            {/* Collapse / Expand Details Toggle */}
            <button
              type="button"
              onClick={() => setShowStageDetails((v) => !v)}
              title="ተጨማሪ የጉባኤ መሳሪያዎች"
              className={`w-10 h-10 rounded-xl border flex items-center justify-center transition ${
                showStageDetails
                  ? 'bg-amber-950/80 border-amber-500 text-amber-300'
                  : 'bg-[#131926] border-slate-700/70 text-slate-200 hover:border-amber-500/50'
              }`}
            >
              {showStageDetails ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          </div>

          {/* Quality / Share / Hymn Popover */}
          {showQualityMenu && (
            <div className="p-3 rounded-xl bg-[#0B0F17] border border-amber-500/40 shadow-2xl flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-400 font-bold">ጥራት:</span>
              {(['1080p', '720p', '360p'] as VideoQualityPreset[]).map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => {
                    handleChangeQuality(q);
                    setShowQualityMenu(false);
                  }}
                  className={`px-2.5 py-1.5 rounded-lg font-bold border transition ${
                    videoQuality === q
                      ? 'bg-amber-500 text-stone-950 border-amber-400'
                      : 'bg-[#131926] text-slate-200 border-slate-700 hover:border-amber-500/50'
                  }`}
                >
                  {q}
                </button>
              ))}
              <button
                type="button"
                onClick={handleToggleScreenShare}
                className={`px-2.5 py-1.5 rounded-lg font-bold border inline-flex items-center gap-1 transition ${
                  isScreenSharing
                    ? 'bg-emerald-950 text-emerald-200 border-emerald-500'
                    : 'bg-[#131926] text-slate-200 border-slate-700'
                }`}
              >
                <Share2 className="w-3.5 h-3.5 text-amber-400" />
                <span>{isScreenSharing ? 'ማጋራት አቁም' : 'ስክሪን አጋራ'}</span>
              </button>
              <button
                type="button"
                onClick={() => toggleSpiritualHymn((playing) => setAudioHymnPlaying(playing))}
                className={`px-2.5 py-1.5 rounded-lg font-bold border inline-flex items-center gap-1 transition ${
                  audioHymnPlaying
                    ? 'bg-amber-950 border-amber-500 text-amber-200'
                    : 'bg-[#131926] border-slate-700 text-slate-200'
                }`}
              >
                <Volume2 className="w-3.5 h-3.5 text-amber-400" />
                <span>{audioHymnPlaying ? 'የበገና ዜማ በርቷል' : 'የበገና ዜማ'}</span>
              </button>
            </div>
          )}

          {/* Expandable Stage Diagnostics / Mobile Link / Volume Controls */}
          {showStageDetails && (
            <div className="p-3 rounded-xl bg-[#0B0F17] border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-bold ${
                    wsConnected
                      ? 'bg-emerald-950/60 border-emerald-700/50 text-emerald-300'
                      : 'bg-red-950/60 border-red-700/50 text-red-300'
                  }`}
                >
                  <Wifi className="w-3.5 h-3.5" />
                  <span>{wsConnected ? 'ሰርቨር ተገናኝቷል' : 'በመገናኘት ላይ...'}</span>
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-[#131926] border border-slate-700/70 text-amber-300 font-bold">
                  {broadcastMode === 'livekit-sfu'
                    ? 'LiveKit SFU'
                    : `${getAudioProfileForTier(networkTier).labelAm}${liveRttMs !== null ? ` · ${liveRttMs}ms` : ''}`}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const nextMuted = !isGlobalAudioMuted;
                    setIsGlobalAudioMuted(nextMuted);
                    if (!nextMuted) unlockRemoteAudio();
                  }}
                  className="px-2.5 py-1 rounded-lg bg-[#131926] border border-slate-700 text-slate-200 font-bold inline-flex items-center gap-1"
                >
                  {isGlobalAudioMuted ? <VolumeX className="w-3.5 h-3.5 text-red-400" /> : <Volume2 className="w-3.5 h-3.5 text-amber-400" />}
                  <span>{isGlobalAudioMuted ? 'ድምፅ ክፈት' : 'ድምፅ ዝጋ'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopyInviteLink}
                  className="px-2.5 py-1 rounded-lg bg-[#131926] border border-slate-700 text-amber-300 font-bold inline-flex items-center gap-1"
                >
                  {linkCopied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{linkCopied ? 'ተቀድቷል' : 'ሊንክ ቅዳ'}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Main Video Stage Window */}
        <div
          ref={stageBoxRef}
          className="relative w-full h-[360px] sm:h-[460px] lg:h-[520px] rounded-2xl border border-amber-500/50 bg-[#151B28] overflow-hidden shadow-inner"
        >
          {/* Always keep localVideoRef mounted so WebRTC/WS streams stay uninterrupted */}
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
            style={{
              filter: resolveVideoFilterCss(lightMode, localDetectedLight),
              transform: activeStageIsSelf && videoZoomPct !== 100 ? `scale(${videoZoomPct / 100})` : undefined,
            }}
            className={`absolute inset-0 w-full h-full object-cover transition-transform duration-150 ${
              !isScreenSharing && facingMode === 'user' ? 'mirror' : ''
            } ${activeStageIsSelf && (isVideoOn || isScreenSharing) ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
          />

          {/* Self camera-off placeholder */}
          {activeStageIsSelf && !isVideoOn && !isScreenSharing && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#121826] text-stone-200 p-4 text-center space-y-3">
              <div className="w-16 h-16 rounded-full bg-amber-950 border border-amber-500/60 flex items-center justify-center text-xl font-extrabold text-amber-300">
                {effectiveName.charAt(0)}
              </div>
              <p className="text-sm text-stone-200 font-bold">{effectiveName} (ካሜራ ዝግ ነው)</p>
              <button
                type="button"
                onClick={handleToggleVideo}
                disabled={requestingMedia}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-stone-950 text-xs font-extrabold inline-flex items-center gap-1.5 shadow-lg transition"
              >
                <Video className="w-4 h-4" />
                <span>{requestingMedia ? 'በመክፈት ላይ...' : 'ካሜራ ክፈት'}</span>
              </button>
            </div>
          )}

          {/* Remote focused stage video when a remote peer is on stage */}
          {!activeStageIsSelf && activeStagePeer && (
            <LivePeerSurface
              peer={activeStagePeer}
              lightMode={lightMode}
              zoomPct={videoZoomPct}
              onVideoHealthChange={handlePeerVideoHealthChange}
            />
          )}

          {/* Night clarity subtle glow overlay */}
          {(lightMode === 'night' || (lightMode === 'auto' && localDetectedLight === 'dark')) &&
            ((activeStageIsSelf && (isVideoOn || isScreenSharing)) || !activeStageIsSelf) && (
              <div className="pointer-events-none absolute inset-0 ring-4 ring-inset ring-amber-50/15 shadow-[inset_0_0_48px_rgba(255,248,230,0.1)]" />
            )}

          {/* Top-Left Compact Name Badge (matching screenshot) */}
          <div className="absolute top-3 left-3 z-20 flex items-center gap-2">
            <div className="px-3 py-1 rounded-lg bg-[#080B12]/85 backdrop-blur-sm border border-amber-500/45 text-xs font-extrabold text-amber-300 flex items-center gap-1.5 shadow">
              <span>
                {activeStageIsSelf
                  ? effectiveName
                  : `${activeStagePeer?.baptismalName || activeStagePeer?.userName}${
                      activeStagePeer?.role === 'priest' ? ' (ቀሲስ)' : ''
                    }`}
              </span>
              {activeStageSeat && (
                <span className="text-[11px] text-slate-300 font-mono tabular-nums">#{activeStageSeat}</span>
              )}
            </div>

            {((activeStageIsSelf && isHandRaised) || (!activeStageIsSelf && activeStagePeer?.isHandRaised)) && (
              <div className="px-2 py-1 rounded-lg bg-amber-500 text-stone-950 text-[11px] font-extrabold flex items-center gap-1 shadow">
                <Hand className="w-3 h-3" />
                <span>ሀሳብ</span>
              </div>
            )}
          </div>

          {/* Top-Right Quick Swap back to Self when viewing a remote peer */}
          {!activeStageIsSelf && (
            <button
              type="button"
              onClick={() => setFocusedStageId('self')}
              className="absolute top-3 right-3 z-20 px-2.5 py-1 rounded-lg bg-[#080B12]/85 border border-slate-700/80 hover:border-amber-500/60 text-[11px] font-bold text-slate-200 hover:text-amber-300 transition"
            >
              ራሴን አሳይ
            </button>
          )}

          {/* Live Mic Meter Subtle Indicator above Dock */}
          {isMicOn && (
            <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-20 w-24 h-1 bg-[#080B12]/70 rounded-full overflow-hidden">
              <div ref={micBarRef} className="h-full bg-amber-400 transition-all duration-75" style={{ width: '0%' }} />
            </div>
          )}

          {/* Bottom-Center Floating 3-Button Media Dock (Mic, Camera, Switch Camera — matches Screenshot 2) */}
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 p-1.5 rounded-2xl bg-[#080B12]/85 backdrop-blur-md border border-slate-700/70 flex items-center gap-2.5 shadow-2xl">
            <button
              type="button"
              onClick={handleToggleMic}
              title={isMicOn ? 'ማይክ ዝጋ' : 'ማይክ ክፈት'}
              className={`w-12 h-11 rounded-xl flex items-center justify-center transition shadow ${
                isMicOn
                  ? 'bg-amber-500 hover:bg-amber-400 text-stone-950'
                  : 'bg-[#161D2B] hover:bg-[#1E2738] border border-red-700/60 text-red-400'
              }`}
            >
              {isMicOn ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
            </button>

            <button
              type="button"
              onClick={handleToggleVideo}
              title={isVideoOn ? 'ካሜራ ዝጋ' : 'ካሜራ ክፈት'}
              className={`w-12 h-11 rounded-xl flex items-center justify-center transition shadow ${
                isVideoOn
                  ? 'bg-amber-500 hover:bg-amber-400 text-stone-950'
                  : 'bg-[#161D2B] hover:bg-[#1E2738] border border-red-700/60 text-red-400'
              }`}
            >
              {isVideoOn ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
            </button>

            <button
              type="button"
              onClick={handleFlipCamera}
              title="ካሜራ ቀይር (ፊት / ኋላ)"
              className="w-12 h-11 rounded-xl bg-[#161D2B] hover:bg-[#1E2738] border border-slate-700/80 text-amber-400 flex items-center justify-center transition shadow"
            >
              <RefreshCw className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Live Reactions Strip (Matches Reference Screenshot 2) */}
        <div className="rounded-2xl bg-[#080B12] border border-slate-800/90 p-3.5 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-extrabold text-amber-400">
            <Zap className="w-4 h-4 shrink-0" />
            <span>የቀጥታ ስሜት (Reactions):-</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {reactionEmojis.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => handleSendReaction(emoji)}
                className="w-11 h-11 rounded-xl bg-[#131926] hover:bg-amber-950/70 border border-slate-700/70 hover:border-amber-500/60 text-xl flex items-center justify-center transition active:scale-90"
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* 2. 24 NUMBERED HALL SEATS SECTION (Matches Reference Screenshots 1 & 3) */}
      <section className="rounded-2xl bg-[#0D111A] border border-slate-800/90 p-4 sm:p-5 space-y-4 shadow-xl">
        <div className="space-y-1.5 pb-3 border-b border-slate-800/80">
          <div className="flex items-center gap-2.5">
            <Armchair className="w-5 h-5 text-amber-400 shrink-0" />
            <h3 className="text-base sm:text-lg font-heading font-extrabold text-slate-100">
              የአዳራሹ የተራ ቁጥር ወንበሮች
            </h3>
          </div>
          <p className="text-xs sm:text-sm text-slate-300 font-semibold">
            የተያዙ ወንበሮች:{' '}
            <span className="text-amber-400 font-extrabold tabular-nums">{occupiedSeatCount}</span> / 24
          </p>
        </div>

        {/* 24 Interactive Numbered Seat Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
          {Array.from({ length: 24 }, (_, idx) => idx + 1).map((seatNum) => {
            const occupant = seatAssignments.get(seatNum);
            const isSeatOnMainStage =
              occupant?.kind === 'self'
                ? activeStageIsSelf
                : occupant?.kind === 'peer' && activeStagePeer?.peerId === occupant.peer.peerId;

            if (!occupant) {
              return (
                <button
                  key={seatNum}
                  type="button"
                  onClick={() => handleSelectSeat(seatNum)}
                  title={`ወንበር ${seatNum} ይያዙ`}
                  className="min-h-[144px] sm:min-h-[156px] rounded-2xl bg-[#080B12] hover:bg-[#101624] border border-slate-800/85 hover:border-amber-500/50 transition relative flex items-center justify-center group text-left"
                >
                  <span className="absolute top-3 left-3.5 text-sm font-bold text-amber-400 tabular-nums">
                    {seatNum}
                  </span>
                  <div className="w-14 h-14 rounded-full border border-dashed border-slate-700/80 group-hover:border-amber-500/60 flex items-center justify-center text-amber-400 transition">
                    <Armchair className="w-6 h-6" />
                  </div>
                </button>
              );
            }

            if (occupant.kind === 'self') {
              return (
                <button
                  key={seatNum}
                  type="button"
                  onClick={() => setFocusedStageId('self')}
                  className={`min-h-[144px] sm:min-h-[156px] rounded-2xl overflow-hidden relative text-left bg-[#111725] border transition ${
                    isSpeaking
                      ? 'border-emerald-400 ring-1 ring-emerald-400/60'
                      : isSeatOnMainStage
                      ? 'border-amber-400 ring-1 ring-amber-400/50'
                      : 'border-amber-600/50 hover:border-amber-400'
                  }`}
                >
                  <SelfSeatPreview
                    stream={screenStreamRef.current || localStreamRef.current}
                    isVideoOn={isVideoOn || isScreenSharing}
                    mirror={!isScreenSharing && facingMode === 'user'}
                    lightMode={lightMode}
                    initialChar={effectiveName.charAt(0)}
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-transparent to-black/45 pointer-events-none" />
                  <span className="absolute top-2.5 left-3 z-10 text-xs font-extrabold text-amber-400 tabular-nums bg-[#080B12]/75 px-1.5 py-0.5 rounded">
                    {seatNum}
                  </span>
                  <span
                    className={`absolute top-2.5 right-2.5 z-10 p-1 rounded-md ${
                      isMicOn ? 'bg-emerald-950/85 text-emerald-300' : 'bg-red-950/85 text-red-300'
                    }`}
                  >
                    {isMicOn ? <Mic className="w-3 h-3" /> : <MicOff className="w-3 h-3" />}
                  </span>
                  <div className="absolute bottom-2 inset-x-2.5 z-10 flex items-center justify-between gap-1">
                    <span className="text-[11px] font-extrabold text-amber-200 truncate">
                      {effectiveName} (እኔ)
                    </span>
                  </div>
                </button>
              );
            }

            const peer = occupant.peer;
            return (
              <button
                key={seatNum}
                type="button"
                onClick={() => setFocusedStageId(peer.peerId)}
                className={`min-h-[144px] sm:min-h-[156px] rounded-2xl overflow-hidden relative text-left bg-[#111725] border transition ${
                  isSeatOnMainStage
                    ? 'border-amber-400 ring-1 ring-amber-400/50'
                    : peer.isMicOn
                    ? 'border-emerald-500/70'
                    : 'border-slate-700/80 hover:border-amber-500/60'
                }`}
              >
                <LivePeerSurface
                  peer={peer}
                  lightMode={lightMode}
                  onVideoHealthChange={handlePeerVideoHealthChange}
                  compact
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-transparent to-black/45 pointer-events-none" />
                <span className="absolute top-2.5 left-3 z-10 text-xs font-extrabold text-amber-400 tabular-nums bg-[#080B12]/75 px-1.5 py-0.5 rounded">
                  {seatNum}
                </span>
                <span
                  className={`absolute top-2.5 right-2.5 z-10 p-1 rounded-md ${
                    peer.isMicOn ? 'bg-emerald-950/85 text-emerald-300' : 'bg-red-950/85 text-red-300'
                  }`}
                >
                  {peer.isMicOn ? <Mic className="w-3 h-3" /> : <MicOff className="w-3 h-3" />}
                </span>
                <div className="absolute bottom-2 inset-x-2.5 z-10 flex items-center justify-between gap-1">
                  <span className="text-[11px] font-extrabold text-slate-100 truncate">
                    {peer.baptismalName || peer.userName}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. BOTTOM COLLAPSIBLE LIVE CHAT & PARTICIPANTS STRIP (Matches bottom of Screenshot 1) */}
      <section className="rounded-2xl bg-[#0D111A] border border-amber-500/40 overflow-hidden shadow-xl">
        <div className="p-3 sm:p-4 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setActiveTabPanel((prev) => (prev === 'none' ? 'chat' : 'none'))}
            className="flex items-center gap-2.5 text-left min-w-0 flex-1"
          >
            <Globe className="w-5 h-5 text-amber-400 shrink-0" />
            <span className="text-xs sm:text-sm font-extrabold text-slate-100 truncate">
              የቀጥታ ቻት እና ተሳታፊዎች ({totalLiveParticipants})
            </span>
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTabPanel((prev) => (prev === 'chat' ? 'none' : 'chat'))}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold border inline-flex items-center gap-1.5 transition ${
                activeTabPanel === 'chat'
                  ? 'bg-amber-500 text-stone-950 border-amber-400'
                  : 'bg-[#131926] border-slate-700 text-slate-200 hover:border-amber-500/50'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>ቻት ({chatMessages.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTabPanel((prev) => (prev === 'participants' ? 'none' : 'participants'))}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold border inline-flex items-center gap-1.5 transition ${
                activeTabPanel === 'participants'
                  ? 'bg-amber-500 text-stone-950 border-amber-400'
                  : 'bg-[#131926] border-slate-700 text-slate-200 hover:border-amber-500/50'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>ተሳታፊዎች</span>
            </button>
          </div>
        </div>

        {activeTabPanel === 'chat' && (
          <div className="border-t border-slate-800 bg-[#080B12] flex flex-col max-h-[380px]">
            <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5">
              {chatMessages.length === 0 && (
                <p className="text-xs text-slate-400 text-center py-6 font-bold">
                  መልእክቶችዎ ለሁሉም የጉባኤው ተሳታፊዎች በቀጥታ ይታያሉ።
                </p>
              )}
              {chatMessages.map((msg) => (
                <div
                  key={msg.id}
                  className={`p-2.5 rounded-xl border text-xs space-y-1 ${
                    msg.isPriest
                      ? 'bg-amber-950/50 border-amber-600/50 text-amber-100'
                      : 'bg-[#111725] border-slate-800 text-slate-100'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className={`font-extrabold ${msg.isPriest ? 'text-amber-300' : 'text-slate-200'}`}>
                      {msg.sender}
                    </span>
                    <span className="text-[10px] text-slate-400 font-mono">{msg.time}</span>
                  </div>
                  <p className="leading-relaxed font-semibold">{msg.text}</p>
                </div>
              ))}
              <div ref={chatBottomRef} />
            </div>

            <div className="px-3 py-2 bg-[#0D111A] border-t border-slate-800 flex gap-1.5 overflow-x-auto text-[11px]">
              {['አሜን!', 'ቃለ ሕይወት ያሰማልን', 'አባታችን ይባርኩን', 'ጸልዩልን'].map((phrase) => (
                <button
                  key={phrase}
                  type="button"
                  onClick={() => sendChatText(phrase)}
                  className="px-2.5 py-1 rounded bg-[#131926] border border-slate-700 hover:border-amber-500/50 text-amber-200 font-bold whitespace-nowrap transition"
                >
                  {phrase}
                </button>
              ))}
            </div>

            <form onSubmit={handleSendMessage} className="p-2.5 bg-[#080B12] border-t border-slate-800 flex gap-2">
              <input
                type="text"
                value={newChatText}
                onChange={(e) => setNewChatText(e.target.value)}
                placeholder="ሀሳብ ወይም ጥያቄ ይጻፉ..."
                className="flex-1 bg-[#131926] border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
              />
              <button
                type="submit"
                className="p-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-stone-950 transition shadow"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>
        )}

        {activeTabPanel === 'participants' && (
          <div className="border-t border-slate-800 bg-[#080B12] p-3.5 space-y-2 max-h-[340px] overflow-y-auto">
            <div className="p-2.5 rounded-xl bg-amber-950/35 border border-amber-600/40 flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-full bg-amber-500 text-stone-950 font-extrabold flex items-center justify-center text-xs">
                  {effectiveName.charAt(0)}
                </div>
                <div>
                  <p className="font-extrabold text-amber-200">
                    {effectiveName} (እኔ) {resolvedSelfSeat ? `· ወንበር #${resolvedSelfSeat}` : ''}
                  </p>
                  <p className="text-[10px] text-slate-300 font-bold">
                    {user.role === 'priest' ? 'ቀሲስ / አስተማሪ' : selfOnStage ? 'መድረክ ላይ' : 'ተመልካች'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {isHandRaised && <Hand className="w-3.5 h-3.5 text-amber-400 animate-bounce" />}
                {isMicOn ? <Mic className="w-3.5 h-3.5 text-emerald-400" /> : <MicOff className="w-3.5 h-3.5 text-red-400" />}
              </div>
            </div>

            {remotePeers.map((p) => (
              <div
                key={p.peerId}
                onClick={() => setFocusedStageId(p.peerId)}
                className="p-2.5 rounded-xl bg-[#111725] border border-slate-800 hover:border-amber-500/40 flex items-center justify-between gap-2 text-xs cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 rounded-full bg-[#192234] text-amber-200 font-extrabold flex items-center justify-center text-xs shrink-0">
                    {(p.baptismalName || p.userName || 'ተ').charAt(0)}
                  </div>
                  <div className="min-w-0">
                    <p className="text-slate-100 font-bold truncate">
                      {p.baptismalName || p.userName} {p.seatNumber ? `· ወንበር #${p.seatNumber}` : ''}
                    </p>
                    <p className="text-[10px] text-slate-400 font-bold">
                      {p.role === 'priest' ? 'ቀሲስ' : p.onStage !== false ? 'መድረክ' : 'ተመልካች'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {user.role === 'priest' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handlePromoteStage(p.peerId, p.onStage === false);
                      }}
                      title={p.onStage === false ? 'ወደ መድረክ አውጣ' : 'ከመድረክ አውርድ'}
                      className="p-1 rounded bg-amber-950/70 border border-amber-700/50 text-amber-300 hover:bg-amber-800"
                    >
                      {p.onStage === false ? (
                        <ArrowUpCircle className="w-3.5 h-3.5" />
                      ) : (
                        <ArrowDownCircle className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                  {p.isHandRaised && <Hand className="w-3.5 h-3.5 text-amber-400 animate-bounce" />}
                  {p.isMicOn ? <Mic className="w-3.5 h-3.5 text-emerald-400" /> : <MicOff className="w-3.5 h-3.5 text-slate-500" />}
                </div>
              </div>
            ))}

            {user.role === 'priest' && remotePeers.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  wsRef.current?.send(JSON.stringify({ type: 'host-mute-all' }));
                }}
                className="w-full py-2.5 mt-2 rounded-xl bg-red-950 hover:bg-red-900 border border-red-700 text-red-200 text-xs font-extrabold"
              >
                ሁሉንም ማይኮች ዝጋ (Mute All)
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
