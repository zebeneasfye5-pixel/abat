// Network-aware Opus SDP, RTCPeerConnection QoS, and Weak-Network Audio Adaptation Helpers

export type NetworkTier = 'good' | 'moderate' | 'weak';

export interface NetworkAudioProfile {
  tier: NetworkTier;
  opusMaxBitrate: number;
  opusPtime: number;
  opusDtx: boolean;
  relaySampleRate: number;
  maxVideoBitrate: number;
  maxVideoFps: number;
  playoutDelayHintSec: number;
  labelAm: string;
}

export interface LiveNetworkMetrics {
  tier: NetworkTier;
  rttMs: number | null;
  lossPct: number;
  effectiveType?: string;
  downlinkMbps?: number;
}

export function getAudioProfileForTier(tier: NetworkTier, preferredVideoBitrate = 950_000, preferredFps = 30): NetworkAudioProfile {
  if (tier === 'weak') {
    return {
      tier: 'weak',
      opusMaxBitrate: 16_000,
      opusPtime: 40,
      opusDtx: true,
      relaySampleRate: 8000, // 8kHz IMA-ADPCM = ~34 kbps binary (works on 2G/edge 3G)
      maxVideoBitrate: Math.min(preferredVideoBitrate, 160_000),
      maxVideoFps: Math.min(preferredFps, 12),
      playoutDelayHintSec: 0.085,
      labelAm: 'ደካማ ኔትወርክ (ድምፅ-ቀዳሚ 34kbps)',
    };
  }
  if (tier === 'moderate') {
    return {
      tier: 'moderate',
      opusMaxBitrate: 24_000,
      opusPtime: 20,
      opusDtx: true,
      relaySampleRate: 12000, // 12kHz IMA-ADPCM = ~50 kbps binary
      maxVideoBitrate: Math.min(preferredVideoBitrate, 420_000),
      maxVideoFps: Math.min(preferredFps, 20),
      playoutDelayHintSec: 0.05,
      labelAm: 'መካከለኛ ኔትወርክ',
    };
  }
  return {
    tier: 'good',
    opusMaxBitrate: 36_000,
    opusPtime: 20,
    opusDtx: false,
    relaySampleRate: 16000, // 16kHz wideband IMA-ADPCM = ~66 kbps binary
    maxVideoBitrate: preferredVideoBitrate,
    maxVideoFps: preferredFps,
    playoutDelayHintSec: 0.03,
    labelAm: 'ፈጣን ግንኙነት',
  };
}

export function detectInitialNetworkTier(): {
  tier: NetworkTier;
  effectiveType?: string;
  downlinkMbps?: number;
  rttMs?: number;
} {
  if (typeof navigator === 'undefined') return { tier: 'moderate' };
  const conn = (navigator as any).connection || (navigator as any).mozConnection || (navigator as any).webkitConnection;
  if (!conn) return { tier: 'good' };

  const effectiveType = typeof conn.effectiveType === 'string' ? conn.effectiveType : undefined;
  const downlinkMbps = typeof conn.downlink === 'number' ? conn.downlink : undefined;
  const rttMs = typeof conn.rtt === 'number' && conn.rtt > 0 ? conn.rtt : undefined;
  const saveData = Boolean(conn.saveData);

  if (
    saveData ||
    effectiveType === 'slow-2g' ||
    effectiveType === '2g' ||
    (downlinkMbps !== undefined && downlinkMbps > 0 && downlinkMbps < 0.7) ||
    (rttMs !== undefined && rttMs >= 450)
  ) {
    return { tier: 'weak', effectiveType, downlinkMbps, rttMs };
  }

  if (
    effectiveType === '3g' ||
    (downlinkMbps !== undefined && downlinkMbps > 0 && downlinkMbps < 2.2) ||
    (rttMs !== undefined && rttMs >= 200)
  ) {
    return { tier: 'moderate', effectiveType, downlinkMbps, rttMs };
  }

  return { tier: 'good', effectiveType, downlinkMbps, rttMs };
}

export function classifyLiveNetworkTier(params: {
  rttMs: number | null;
  lossPct: number;
  wsRttMs?: number | null;
}): NetworkTier {
  const baseline = detectInitialNetworkTier();
  const rttCandidates = [params.rttMs, params.wsRttMs, baseline.rttMs].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
  );
  const rtt = rttCandidates.length > 0 ? Math.max(...rttCandidates) : null;

  if (
    baseline.tier === 'weak' ||
    params.lossPct >= 5 ||
    (rtt !== null && rtt >= 380)
  ) {
    return 'weak';
  }
  if (
    baseline.tier === 'moderate' ||
    params.lossPct >= 1.8 ||
    (rtt !== null && rtt >= 175)
  ) {
    return 'moderate';
  }
  return 'good';
}

export function getVoiceOptimizedAudioConstraints(): MediaTrackConstraints {
  return {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
    sampleRate: 48000,
    ...(typeof window !== 'undefined'
      ? ({
          googEchoCancellation: true,
          googAutoGainControl: true,
          googNoiseSuppression: true,
          googHighpassFilter: true,
          googTypingNoiseDetection: true,
        } as Record<string, unknown>)
      : {}),
  };
}

function setSdpFmtpParam(line: string, key: string, value: string): string {
  const re = new RegExp(`([;\\s])${key}=[^;\\r\\n]*`, 'i');
  if (re.test(line)) {
    return line.replace(re, `$1${key}=${value}`);
  }
  return `${line};${key}=${value}`;
}

export function preferRobustOpusSdp(
  sdp?: string,
  options?: { maxAverageBitrate?: number; ptime?: number; useDtx?: boolean }
): string | undefined {
  if (!sdp) return sdp;
  const maxBitrate = options?.maxAverageBitrate ?? 32000;
  const ptime = options?.ptime ?? 20;
  const useDtx = options?.useDtx ?? false;

  const lines = sdp.split('\r\n');
  const opusPt = lines
    .map((line) => line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i)?.[1])
    .find(Boolean);
  if (!opusPt) return sdp;

  const fmtpPrefix = `a=fmtp:${opusPt} `;
  let replacedFmtp = false;
  const nextLines = lines.map((line) => {
    if (line.startsWith(fmtpPrefix)) {
      replacedFmtp = true;
      let next = setSdpFmtpParam(line, 'minptime', '10');
      next = setSdpFmtpParam(next, 'ptime', String(ptime));
      next = setSdpFmtpParam(next, 'maxptime', '40');
      next = setSdpFmtpParam(next, 'useinbandfec', '1');
      next = setSdpFmtpParam(next, 'usedtx', useDtx ? '1' : '0');
      next = setSdpFmtpParam(next, 'cbr', '0');
      next = setSdpFmtpParam(next, 'stereo', '0');
      next = setSdpFmtpParam(next, 'maxaveragebitrate', String(maxBitrate));
      return next;
    }
    return line;
  });

  if (!replacedFmtp) {
    const idx = nextLines.findIndex((l) => l.startsWith(`a=rtpmap:${opusPt} `));
    if (idx !== -1) {
      nextLines.splice(
        idx + 1,
        0,
        `${fmtpPrefix}minptime=10;ptime=${ptime};maxptime=40;useinbandfec=1;usedtx=${useDtx ? '1' : '0'};cbr=0;stereo=0;maxaveragebitrate=${maxBitrate}`
      );
    }
  }
  return nextLines.join('\r\n');
}

export function applyReceiverPlayoutHint(pc: RTCPeerConnection | null | undefined, tier: NetworkTier): void {
  if (!pc) return;
  const targetDelaySec = tier === 'weak' ? 0.085 : tier === 'moderate' ? 0.05 : 0.03;
  try {
    for (const receiver of pc.getReceivers()) {
      if (receiver.track?.kind === 'audio' && 'playoutDelayHint' in receiver) {
        (receiver as any).playoutDelayHint = targetDelaySec;
      }
      if (receiver.track?.kind === 'audio' && 'jitterBufferTarget' in receiver) {
        (receiver as any).jitterBufferTarget = Math.round(targetDelaySec * 1000);
      }
    }
  } catch {}
}

export async function applySenderVoiceFirstQoS(
  sender: RTCRtpSender | undefined,
  kind: 'audio' | 'video',
  options: {
    tier: NetworkTier;
    preferredVideoBitrate: number;
    preferredVideoFps: number;
    voiceOnlyMode?: boolean;
  }
): Promise<void> {
  if (!sender) return;
  const profile = getAudioProfileForTier(
    options.tier,
    options.preferredVideoBitrate,
    options.preferredVideoFps
  );

  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }

    if (kind === 'audio') {
      params.encodings[0].maxBitrate = profile.opusMaxBitrate;
      (params.encodings[0] as any).priority = 'high';
      (params.encodings[0] as any).networkPriority = 'high';
      (params.encodings[0] as any).ptime = profile.opusPtime;
    } else {
      const vidBitrate = options.voiceOnlyMode ? 64_000 : profile.maxVideoBitrate;
      const vidFps = options.voiceOnlyMode ? 5 : profile.maxVideoFps;
      params.encodings.forEach((enc, idx) => {
        if (idx === params.encodings.length - 1) {
          enc.maxBitrate = vidBitrate;
        } else {
          enc.maxBitrate = Math.min(enc.maxBitrate || vidBitrate, vidBitrate);
        }
        enc.maxFramerate = vidFps;
        if (options.tier === 'weak' && idx === params.encodings.length - 1) {
          enc.scaleResolutionDownBy = Math.max(enc.scaleResolutionDownBy || 1, 2);
        } else if (enc.scaleResolutionDownBy && enc.scaleResolutionDownBy > 1 && options.tier === 'good') {
          enc.scaleResolutionDownBy = 1;
        }
        (enc as any).priority = 'very-low';
        (enc as any).networkPriority = 'low';
      });
      (params as any).degradationPreference = 'maintain-framerate';
    }
    await sender.setParameters(params);
  } catch {
    // Graceful fallback when browser omits optional RTCRtpEncodingParameters
  }
}

export async function extractPcQualityStats(pc: RTCPeerConnection): Promise<{
  rttMs: number | null;
  lossPct: number;
  inboundAudioBytes: number;
  outboundAudioPackets: number;
  outboundAudioFound: boolean;
  outboundVideoFrames: number;
  outboundVideoFound: boolean;
}> {
  const stats = await pc.getStats();
  let rttMs: number | null = null;
  let inboundAudioBytes = 0;
  let inboundPackets = 0;
  let inboundLost = 0;
  let outboundAudioPackets = 0;
  let outboundAudioFound = false;
  let outboundVideoFrames = 0;
  let outboundVideoFound = false;

  stats.forEach((report) => {
    if (
      report.type === 'candidate-pair' &&
      (report.nominated || report.state === 'succeeded') &&
      typeof report.currentRoundTripTime === 'number'
    ) {
      rttMs = Math.round(report.currentRoundTripTime * 1000);
    } else if (report.type === 'remote-inbound-rtp' && report.kind === 'audio') {
      if (typeof report.roundTripTime === 'number') {
        rttMs = Math.round(report.roundTripTime * 1000);
      }
      if (typeof report.fractionLost === 'number') {
        inboundLost += report.fractionLost * 100;
      }
    } else if (report.type === 'inbound-rtp' && report.kind === 'audio') {
      inboundAudioBytes += Number(report.bytesReceived || 0);
      inboundPackets += Number(report.packetsReceived || 0);
      inboundLost += Math.max(0, Number(report.packetsLost || 0));
    } else if (report.type === 'outbound-rtp' && report.kind === 'audio') {
      outboundAudioFound = true;
      outboundAudioPackets += Number(report.packetsSent || 0);
    } else if (report.type === 'outbound-rtp' && report.kind === 'video') {
      outboundVideoFound = true;
      outboundVideoFrames += Number(report.framesSent || 0);
    }
  });

  const totalPk = inboundPackets + inboundLost;
  const lossPct = totalPk > 10 ? Math.min(100, (inboundLost / totalPk) * 100) : 0;

  return {
    rttMs,
    lossPct,
    inboundAudioBytes,
    outboundAudioPackets,
    outboundAudioFound,
    outboundVideoFrames,
    outboundVideoFound,
  };
}
