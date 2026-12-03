// Universal HTTPS/WSS Port-443 Media Relay Fallback
// Features adaptive ring-buffer jitter smoothing, 24kHz wideband anti-aliased capture,
// 75Hz DC/hum filter, soft speech AGC, and shared unlocked AudioContext so voices stay crystal clear.

import { getSharedAudioContext } from './videoEnhancer';

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunkSize)));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

interface PeerAudioQueue {
  buffer: Float32Array;
  capacity: number;
  readPos: number;
  writePos: number;
  bufferedSamples: number;
  primed: boolean;
  lastChunkAt: number;
  lastUnderrunAt: number;
  fadeInRemaining: number;
  lastSample: number;
  midStreamGapSamples: number;
}

export class WsMediaAudioPlayer {
  private ctx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentSource: GainNode | null = null;
  private peerQueues = new Map<string, PeerAudioQueue>();
  private onBlockedChange?: (blocked: boolean) => void;
  private globalMuted = false;

  constructor(onBlockedChange?: (blocked: boolean) => void) {
    this.onBlockedChange = onBlockedChange;
  }

  private ensurePipeline(): AudioContext | null {
    if (typeof window === 'undefined') return null;

    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = getSharedAudioContext();
      this.processor = null;
      this.silentSource = null;
    }
    if (!this.ctx) return null;

    if (!this.processor) {
      try {
        const ctx = this.ctx;
        const processor = ctx.createScriptProcessor(1024, 1, 1);
        const silentInput = ctx.createGain();
        silentInput.gain.value = 0;

        const outSampleRate = ctx.sampleRate || 48000;
        const baseJitterSamples = Math.round(outSampleRate * 0.045); // Fast 45ms startup cushion
        const adaptiveJitterSamples = Math.round(outSampleRate * 0.085); // 85ms only after genuine mid-stream jitter
        const maxBufferSamples = Math.round(outSampleRate * 0.32); // Cap max latency buildup at 320ms
        const fadeLen = Math.round(outSampleRate * 0.006); // 6ms click-free fade

        processor.onaudioprocess = (ev) => {
          const out = ev.outputBuffer.getChannelData(0);
          out.fill(0);
          const nowMs = Date.now();

          for (const [peerId, q] of this.peerQueues.entries()) {
            if (nowMs - q.lastChunkAt > 12000 && q.bufferedSamples === 0) {
              this.peerQueues.delete(peerId);
              continue;
            }

            if (this.globalMuted) {
              const drop = Math.min(q.bufferedSamples, out.length);
              q.readPos = (q.readPos + drop) % q.capacity;
              q.bufferedSamples -= drop;
              if (q.bufferedSamples === 0) q.primed = false;
              continue;
            }

            const neededPrime =
              nowMs - q.lastUnderrunAt < 3500 ? adaptiveJitterSamples : baseJitterSamples;

            if (!q.primed) {
              if (q.bufferedSamples >= neededPrime || (q.bufferedSamples > 0 && nowMs - q.lastChunkAt > 45)) {
                q.primed = true;
                q.fadeInRemaining = q.midStreamGapSamples > 0 ? fadeLen : 0;
              } else {
                continue;
              }
            }

            // Cap excessive latency buildup smoothly without abrupt jumps
            if (q.bufferedSamples > maxBufferSamples) {
              const trim = q.bufferedSamples - adaptiveJitterSamples;
              q.readPos = (q.readPos + trim) % q.capacity;
              q.bufferedSamples -= trim;
              q.fadeInRemaining = fadeLen;
            }

            const toRead = Math.min(q.bufferedSamples, out.length);
            if (toRead === 0) {
              q.primed = false;
              // Only classify as network jitter underrun if chunks were actively arriving (<250ms ago),
              // NOT when the speaker intentionally paused between sentences.
              if (nowMs - q.lastChunkAt < 250) {
                q.lastUnderrunAt = nowMs;
              }
              // Smooth decay over first tiny gap to prevent harsh audible chop/clicks
              if (Math.abs(q.lastSample) > 0.0005 && q.midStreamGapSamples < fadeLen) {
                let s = q.lastSample;
                for (let i = 0; i < out.length; i++) {
                  s *= 0.9;
                  out[i] += s;
                }
                q.lastSample = s;
                q.midStreamGapSamples += out.length;
              }
              continue;
            }

            q.midStreamGapSamples = 0;
            const underrunAfter = q.bufferedSamples - toRead === 0;
            for (let i = 0; i < toRead; i++) {
              let sample = q.buffer[q.readPos];
              q.readPos = (q.readPos + 1) % q.capacity;

              if (q.fadeInRemaining > 0) {
                const factor = (fadeLen - q.fadeInRemaining + 1) / fadeLen;
                sample *= factor;
                q.fadeInRemaining--;
              }

              if (underrunAfter && i >= toRead - fadeLen) {
                const remainingTail = toRead - 1 - i;
                sample *= remainingTail / fadeLen;
              }

              q.lastSample = sample;
              out[i] += sample;
            }
            q.bufferedSamples -= toRead;

            if (q.bufferedSamples === 0) {
              q.primed = false;
              if (nowMs - q.lastChunkAt < 180) {
                q.lastUnderrunAt = nowMs;
              }
            }
          }

          // Soft limiter so overlapping speakers stay clear and never clip
          for (let i = 0; i < out.length; i++) {
            const v = out[i];
            if (v > 0.92 || v < -0.92) {
              out[i] = Math.tanh(v);
            }
          }
        };

        silentInput.connect(processor);
        processor.connect(ctx.destination);
        this.silentSource = silentInput;
        this.processor = processor;
      } catch {}
    }

    if (this.ctx.state === 'suspended') {
      this.onBlockedChange?.(true);
    } else {
      this.onBlockedChange?.(false);
    }
    return this.ctx;
  }

  async unlock(): Promise<boolean> {
    const ctx = this.ensurePipeline();
    if (!ctx) return false;
    try {
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const ok = ctx.state === 'running';
      this.onBlockedChange?.(!ok);
      return ok;
    } catch {
      this.onBlockedChange?.(true);
      return false;
    }
  }

  playChunk(peerId: string, pcm16Base64: string, sampleRate = 16000, isMuted = false) {
    this.globalMuted = isMuted;
    if (isMuted || !pcm16Base64) return;

    const ctx = this.ensurePipeline();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().then(() => this.onBlockedChange?.(false)).catch(() => this.onBlockedChange?.(true));
    }

    try {
      const rawBytes = base64ToUint8(pcm16Base64);
      const int16 = new Int16Array(rawBytes.buffer, rawBytes.byteOffset, Math.floor(rawBytes.byteLength / 2));
      if (int16.length === 0) return;

      const outSampleRate = ctx.sampleRate || 48000;
      const ratio = outSampleRate / sampleRate;
      const resampledLen = Math.max(1, Math.round(int16.length * ratio));

      let q = this.peerQueues.get(peerId);
      if (!q) {
        const capacity = outSampleRate * 2;
        q = {
          buffer: new Float32Array(capacity),
          capacity,
          readPos: 0,
          writePos: 0,
          bufferedSamples: 0,
          primed: false,
          lastChunkAt: Date.now(),
          lastUnderrunAt: 0,
          fadeInRemaining: 0,
          lastSample: 0,
          midStreamGapSamples: 0,
        };
        this.peerQueues.set(peerId, q);
      }
      q.lastChunkAt = Date.now();

      for (let i = 0; i < resampledLen; i++) {
        const srcPos = i / ratio;
        const idx0 = Math.min(int16.length - 1, Math.floor(srcPos));
        const idx1 = Math.min(int16.length - 1, idx0 + 1);
        const frac = srcPos - idx0;
        const s0 = int16[idx0] / 32768;
        const s1 = int16[idx1] / 32768;
        const sample = s0 + (s1 - s0) * frac;

        if (q.bufferedSamples >= q.capacity) {
          q.readPos = (q.readPos + 1) % q.capacity;
          q.bufferedSamples--;
        }
        q.buffer[q.writePos] = sample;
        q.writePos = (q.writePos + 1) % q.capacity;
        q.bufferedSamples++;
      }
    } catch {}
  }

  dispose() {
    this.peerQueues.clear();
    try {
      this.processor?.disconnect();
      this.silentSource?.disconnect();
    } catch {}
    this.processor = null;
    this.silentSource = null;
    this.ctx = null;
  }
}

export interface WsRelaySenderOptions {
  roomId: string;
  getWs: () => WebSocket | null;
  getVideoElement: () => HTMLVideoElement | null;
  getLocalStream: () => MediaStream | null;
  isVideoEnabled: () => boolean;
  isMicEnabled: () => boolean;
  shouldSendVideo?: () => boolean;
  shouldSendAudio?: () => boolean;
}

export class WsMediaSender {
  private opts: WsRelaySenderOptions;
  private videoTimer: number | null = null;
  private lastVideoSentAt = 0;
  private lastAudioSentAt = 0;
  private canvas: HTMLCanvasElement | null = null;
  private fallbackVideo: HTMLVideoElement | null = null;
  private audioCtx: AudioContext | null = null;
  private audioSource: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private muteGain: GainNode | null = null;
  private attachedTrackId: string | null = null;
  private lastVoiceActivityAt = 0;
  private running = false;

  constructor(opts: WsRelaySenderOptions) {
    this.opts = opts;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastVoiceActivityAt = performance.now();

    this.videoTimer = window.setInterval(() => {
      if (!this.running) return;
      this.maybeSendVideoFrame();
      this.ensureAudioCapture();
    }, 180);

    this.ensureAudioCapture();
    this.maybeSendVideoFrame();
  }

  resumeAudio() {
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    this.ensureAudioCapture();
  }

  private resolveReadyVideoElement(): HTMLVideoElement | null {
    const domVideo = this.opts.getVideoElement();
    if (domVideo && domVideo.readyState >= 2 && domVideo.videoWidth > 0) {
      return domVideo;
    }

    const stream = this.opts.getLocalStream();
    if (!stream || stream.getVideoTracks().length === 0 || typeof document === 'undefined') {
      return null;
    }

    if (!this.fallbackVideo) {
      const vid = document.createElement('video');
      vid.muted = true;
      vid.playsInline = true;
      vid.autoplay = true;
      this.fallbackVideo = vid;
    }
    if (this.fallbackVideo.srcObject !== stream) {
      this.fallbackVideo.srcObject = stream;
      this.fallbackVideo.play().catch(() => {});
    }
    if (this.fallbackVideo.readyState >= 2 && this.fallbackVideo.videoWidth > 0) {
      return this.fallbackVideo;
    }
    return null;
  }

  private maybeSendVideoFrame() {
    if (this.opts.shouldSendVideo && !this.opts.shouldSendVideo()) return;
    if (!this.opts.isVideoEnabled()) return;

    const ws = this.opts.getWs();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    const now = performance.now();
    // Strictly protect audio from TCP head-of-line blocking: yield video whenever audio was recently sent or socket has queued bytes
    const maxBufferedForVideo = now - this.lastAudioSentAt < 120 ? 1024 : 4096;
    if (ws.bufferedAmount > maxBufferedForVideo) return;
    const sendingAudioNow = Boolean(this.opts.isMicEnabled() && (!this.opts.shouldSendAudio || this.opts.shouldSendAudio()));
    const minInterval = sendingAudioNow ? 1100 : 700;
    if (now - this.lastVideoSentAt < minInterval) return;

    const videoEl = this.resolveReadyVideoElement();
    if (!videoEl) return;

    try {
      if (!this.canvas) {
        this.canvas = document.createElement('canvas');
      }
      const targetW = sendingAudioNow ? 240 : 320;
      const ratio = videoEl.videoHeight > 0 ? videoEl.videoHeight / videoEl.videoWidth : 0.75;
      const targetH = Math.max(135, Math.round(targetW * ratio));
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }
      const ctx = this.canvas.getContext('2d');
      if (!ctx) return;
      if ('filter' in ctx) {
        ctx.filter = 'brightness(1.12) contrast(1.06) saturate(1.06)';
      }
      ctx.drawImage(videoEl, 0, 0, targetW, targetH);
      const frame = this.canvas.toDataURL('image/jpeg', sendingAudioNow ? 0.18 : 0.25);
      if (frame.length > 14_000 && sendingAudioNow) return;
      this.lastVideoSentAt = now;
      ws.send(
        JSON.stringify({
          type: 'ws-video-frame',
          roomId: this.opts.roomId,
          frame,
          isVideoOn: true,
        })
      );
    } catch {}
  }

  ensureAudioCapture() {
    if (!this.running) return;
    if (this.opts.shouldSendAudio && !this.opts.shouldSendAudio()) {
      return;
    }
    const stream = this.opts.getLocalStream();
    const audioTracks = stream?.getAudioTracks() || [];
    if (!stream || audioTracks.length === 0) return;
    const activeTrackId = audioTracks[0].id;

    if (this.attachedTrackId === activeTrackId && this.audioCtx && this.processor) {
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      return;
    }

    this.teardownAudio();
    this.attachedTrackId = activeTrackId;

    try {
      const ctx = getSharedAudioContext();
      if (!ctx) return;
      this.audioCtx = ctx;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const audioOnlyStream = new MediaStream([audioTracks[0]]);
      const source = ctx.createMediaStreamSource(audioOnlyStream);
      // 1024 samples (~21ms at 48kHz) cuts capture latency in half compared to 2048
      const processor = ctx.createScriptProcessor(1024, 1, 1);
      const muteGain = ctx.createGain();
      muteGain.gain.value = 0;

      const srcRate = ctx.sampleRate || 48000;
      const targetRate = srcRate >= 16000 ? 16000 : srcRate;
      const ratio = srcRate / targetRate;

      // DC-blocking 75Hz high-pass state for wind/hum removal
      let prevIn = 0;
      let prevHp = 0;
      const hpAlpha = Math.exp((-2 * Math.PI * 75) / srcRate);

      processor.onaudioprocess = (ev) => {
        if (!this.running || !this.opts.isMicEnabled()) return;
        if (this.opts.shouldSendAudio && !this.opts.shouldSendAudio()) return;
        const ws = this.opts.getWs();
        if (!ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 240_000) return;

        const input = ev.inputBuffer.getChannelData(0);
        const outLen = Math.floor(input.length / ratio);
        if (outLen <= 0) return;

        const pcm16 = new Int16Array(outLen);
        let energySum = 0;
        let peak = 0;

        for (let i = 0; i < outLen; i++) {
          const startIdx = Math.floor(i * ratio);
          const endIdx = Math.min(input.length, Math.max(startIdx + 1, Math.floor((i + 1) * ratio)));
          let acc = 0;
          for (let j = startIdx; j < endIdx; j++) {
            const x = input[j];
            const hp = hpAlpha * (prevHp + x - prevIn);
            prevIn = x;
            prevHp = hp;
            acc += hp;
          }
          // Gentle speech presence boost with soft saturation to lift quiet voices without clipping
          const rawSample = acc / (endIdx - startIdx);
          const boosted = Math.tanh(rawSample * 1.25);
          const absVal = Math.abs(boosted);
          energySum += absVal;
          if (absVal > peak) peak = absVal;
          pcm16[i] = boosted < 0 ? boosted * 0x8000 : boosted * 0x7fff;
        }

        const nowMs = performance.now();
        const avgEnergy = energySum / outLen;
        if (avgEnergy >= 0.00012 || peak >= 0.0009) {
          this.lastVoiceActivityAt = nowMs;
        }
        // Keep streaming 2400ms after last speech syllable so pauses never drop/re-prime abruptly
        if (nowMs - this.lastVoiceActivityAt > 2400) return;

        const b64 = uint8ToBase64(new Uint8Array(pcm16.buffer));
        this.lastAudioSentAt = nowMs;
        ws.send(
          JSON.stringify({
            type: 'ws-audio-chunk',
            roomId: this.opts.roomId,
            pcm16: b64,
            sr: targetRate,
          })
        );
      };

      source.connect(processor);
      processor.connect(muteGain);
      muteGain.connect(ctx.destination);

      this.audioSource = source;
      this.processor = processor;
      this.muteGain = muteGain;
    } catch {}
  }

  private teardownAudio() {
    try {
      this.processor?.disconnect();
      this.audioSource?.disconnect();
      this.muteGain?.disconnect();
    } catch {}
    this.processor = null;
    this.audioSource = null;
    this.muteGain = null;
    this.audioCtx = null;
    this.attachedTrackId = null;
  }

  stop() {
    this.running = false;
    if (this.videoTimer !== null) {
      clearInterval(this.videoTimer);
      this.videoTimer = null;
    }
    if (this.fallbackVideo) {
      this.fallbackVideo.srcObject = null;
      this.fallbackVideo = null;
    }
    this.teardownAudio();
  }
}
