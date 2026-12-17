// Universal HTTPS/WSS Port-443 Media Relay Fallback
// Features:
// - 4:1 IMA-ADPCM speech codec + compact binary WebSocket frames (64 kbps @ 16kHz, 34 kbps @ 8kHz weak networks)
// - Off-main-thread AudioWorklet capture & playback (with automatic ScriptProcessor fallback)
// - Smooth time-scale jitter buffer adaptation + soft PLC + 80Hz high-pass DC filter + soft speech leveling

import { getSharedAudioContext } from './videoEnhancer';
import { NetworkTier } from './networkAudio';

// WebSocket Binary Media Frame Opcodes (matches server.ts)
export const WS_BIN_AUDIO_UP = 0x01;
export const WS_BIN_AUDIO_DOWN = 0x02;

const IMA_INDEX_TABLE = [
  -1, -1, -1, -1, 2, 4, 6, 8,
  -1, -1, -1, -1, 2, 4, 6, 8,
];

const IMA_STEP_TABLE = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31,
  34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143,
  157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658,
  724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024,
  3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
  15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

/**
 * Stateless per-packet 4:1 IMA-ADPCM encoder.
 * Packet header (5 bytes): [predLo, predHi, initialStepIndex, sampleCountLo, sampleCountHi]
 * First sample (pcm[0]) is stored verbatim in predictor so packet loss never causes DC/amplitude drift.
 */
export function encodeImaAdpcm(pcm: Int16Array, initialStepIndex = 0): { bytes: Uint8Array; endStepIndex: number } {
  const n = pcm.length;
  if (n === 0) return { bytes: new Uint8Array(0), endStepIndex: initialStepIndex };

  const numDeltas = Math.max(0, n - 1);
  const packedLen = Math.ceil(numDeltas / 2);
  const out = new Uint8Array(5 + packedLen);

  let predictor = pcm[0];
  let stepIndex = Math.max(0, Math.min(88, initialStepIndex));
  if (n > 1 && stepIndex === 0) {
    const firstDiff = Math.abs(pcm[1] - predictor);
    while (stepIndex < 88 && IMA_STEP_TABLE[stepIndex] < firstDiff) {
      stepIndex++;
    }
  }

  out[0] = predictor & 0xff;
  out[1] = (predictor >> 8) & 0xff;
  out[2] = stepIndex;
  out[3] = n & 0xff;
  out[4] = (n >> 8) & 0xff;

  let step = IMA_STEP_TABLE[stepIndex];
  for (let i = 1; i < n; i++) {
    const sample = pcm[i];
    let diff = sample - predictor;
    let nibble = 0;
    if (diff < 0) {
      nibble = 8;
      diff = -diff;
    }

    let delta = step >> 3;
    if (diff >= step) {
      nibble |= 4;
      diff -= step;
      delta += step;
    }
    step >>= 1;
    if (diff >= step) {
      nibble |= 2;
      diff -= step;
      delta += step;
    }
    step >>= 1;
    if (diff >= step) {
      nibble |= 1;
      delta += step;
    }

    if (nibble & 8) predictor -= delta;
    else predictor += delta;

    if (predictor > 32767) predictor = 32767;
    else if (predictor < -32768) predictor = -32768;

    stepIndex += IMA_INDEX_TABLE[nibble];
    if (stepIndex < 0) stepIndex = 0;
    else if (stepIndex > 88) stepIndex = 88;
    step = IMA_STEP_TABLE[stepIndex];

    const deltaIdx = i - 1;
    const byteIdx = 5 + (deltaIdx >> 1);
    if ((deltaIdx & 1) === 0) {
      out[byteIdx] = nibble & 0x0f;
    } else {
      out[byteIdx] |= (nibble & 0x0f) << 4;
    }
  }

  return { bytes: out, endStepIndex: stepIndex };
}

export function decodeImaAdpcm(bytes: Uint8Array): Int16Array {
  if (bytes.length < 5) return new Int16Array(0);

  let predictor = (bytes[0] | (bytes[1] << 8));
  if (predictor >= 0x8000) predictor -= 0x10000;
  let stepIndex = Math.max(0, Math.min(88, bytes[2]));
  const totalSamples = bytes[3] | (bytes[4] << 8);
  if (totalSamples <= 0 || totalSamples > 8192) return new Int16Array(0);

  const out = new Int16Array(totalSamples);
  out[0] = predictor;

  let step = IMA_STEP_TABLE[stepIndex];
  for (let i = 1; i < totalSamples; i++) {
    const deltaIdx = i - 1;
    const byteIdx = 5 + (deltaIdx >> 1);
    if (byteIdx >= bytes.length) break;

    const nibble = (deltaIdx & 1) === 0 ? bytes[byteIdx] & 0x0f : (bytes[byteIdx] >> 4) & 0x0f;

    let delta = step >> 3;
    if (nibble & 4) delta += step;
    if (nibble & 2) delta += step >> 1;
    if (nibble & 1) delta += step >> 2;

    if (nibble & 8) predictor -= delta;
    else predictor += delta;

    if (predictor > 32767) predictor = 32767;
    else if (predictor < -32768) predictor = -32768;

    out[i] = predictor;

    stepIndex += IMA_INDEX_TABLE[nibble];
    if (stepIndex < 0) stepIndex = 0;
    else if (stepIndex > 88) stepIndex = 88;
    step = IMA_STEP_TABLE[stepIndex];
  }

  return out;
}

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

// Inline AudioWorklet modules registered once per AudioContext
const registeredWorklets = new WeakSet<AudioContext>();
const pendingWorkletLoads = new WeakMap<AudioContext, Promise<boolean>>();

const WORKLET_PROCESSOR_CODE = `
class QhAudioPlayerWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queues = new Map();
    this.muted = false;
    this.weakNetwork = false;
    this.port.onmessage = (e) => {
      const msg = e.data;
      if (!msg) return;
      if (msg.type === 'mute') {
        this.muted = Boolean(msg.muted);
      } else if (msg.type === 'tier') {
        this.weakNetwork = Boolean(msg.weak);
      } else if (msg.type === 'chunk' && msg.samples) {
        const samples = msg.samples;
        let q = this.queues.get(msg.peerId);
        if (!q) {
          const cap = Math.round(sampleRate * 1.5);
          q = {
            buf: new Float32Array(cap),
            cap,
            readPos: 0,
            writePos: 0,
            buffered: 0,
            primed: false,
            lastChunkMs: currentTime * 1000,
            lastUnderrunMs: 0,
            fadeInRem: 0,
            lastSample: 0,
            gapSamples: 0,
            fracPos: 0
          };
          this.queues.set(msg.peerId, q);
        }
        q.lastChunkMs = currentTime * 1000;
        for (let i = 0; i < samples.length; i++) {
          if (q.buffered >= q.cap) {
            q.readPos = (q.readPos + 1) % q.cap;
            q.buffered--;
          }
          q.buf[q.writePos] = samples[i];
          q.writePos = (q.writePos + 1) % q.cap;
          q.buffered++;
        }
      } else if (msg.type === 'clear') {
        this.queues.clear();
      }
    };
  }

  process(inputs, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return true;
    out.fill(0);

    const nowMs = currentTime * 1000;
    const basePrime = Math.round(sampleRate * (this.weakNetwork ? 0.045 : 0.024));
    const jitterPrime = Math.round(sampleRate * (this.weakNetwork ? 0.095 : 0.065));
    const catchupThreshold = Math.round(sampleRate * (this.weakNetwork ? 0.14 : 0.10));
    const maxBuffer = Math.round(sampleRate * 0.28);
    const fadeLen = Math.round(sampleRate * 0.006);

    for (const [peerId, q] of this.queues.entries()) {
      if (nowMs - q.lastChunkMs > 12000 && q.buffered === 0) {
        this.queues.delete(peerId);
        continue;
      }

      if (this.muted) {
        const drop = Math.min(q.buffered, out.length);
        q.readPos = (q.readPos + drop) % q.cap;
        q.buffered -= drop;
        if (q.buffered === 0) q.primed = false;
        continue;
      }

      const neededPrime = (nowMs - q.lastUnderrunMs < 3500) ? jitterPrime : basePrime;
      if (!q.primed) {
        if (q.buffered >= neededPrime || (q.buffered > 0 && nowMs - q.lastChunkMs > 38)) {
          q.primed = true;
          q.fadeInRem = q.gapSamples > 0 ? fadeLen : 0;
        } else {
          continue;
        }
      }

      if (q.buffered > maxBuffer) {
        const trim = q.buffered - jitterPrime;
        q.readPos = (q.readPos + trim) % q.cap;
        q.buffered -= trim;
        q.fadeInRem = fadeLen;
      }

      if (q.buffered <= 0) {
        q.primed = false;
        if (nowMs - q.lastChunkMs < 240) q.lastUnderrunMs = nowMs;
        if (Math.abs(q.lastSample) > 0.0004 && q.gapSamples < fadeLen) {
          let s = q.lastSample;
          for (let i = 0; i < out.length; i++) {
            s *= 0.9;
            out[i] += s;
          }
          q.lastSample = s;
          q.gapSamples += out.length;
        }
        continue;
      }

      q.gapSamples = 0;
      // Smooth 1.05x drift catchup when queue grows mildly above target latency (zero clicks)
      const step = q.buffered > catchupThreshold ? 1.05 : 1.0;

      for (let i = 0; i < out.length; i++) {
        if (q.buffered <= 0) {
          q.primed = false;
          if (nowMs - q.lastChunkMs < 200) q.lastUnderrunMs = nowMs;
          let s = q.lastSample;
          for (let k = i; k < out.length; k++) {
            s *= 0.88;
            out[k] += s;
          }
          q.lastSample = s;
          break;
        }

        let sample = q.buf[q.readPos];
        if (step > 1.0 && q.buffered > 1) {
          const nextIdx = (q.readPos + 1) % q.cap;
          sample = sample + (q.buf[nextIdx] - sample) * q.fracPos;
        }

        q.fracPos += step;
        const adv = Math.floor(q.fracPos);
        if (adv > 0) {
          const actualAdv = Math.min(adv, q.buffered);
          q.readPos = (q.readPos + actualAdv) % q.cap;
          q.buffered -= actualAdv;
          q.fracPos -= adv;
        }

        if (q.fadeInRem > 0) {
          sample *= (fadeLen - q.fadeInRem + 1) / fadeLen;
          q.fadeInRem--;
        }
        if (q.buffered < fadeLen && q.buffered > 0) {
          sample *= q.buffered / fadeLen;
        }
        q.lastSample = sample;
        out[i] += sample;
      }
    }

    for (let i = 0; i < out.length; i++) {
      const v = out[i];
      if (v > 0.9 || v < -0.9) out[i] = Math.tanh(v);
    }
    return true;
  }
}

class QhAudioCaptureWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frameLen = 768;
    this.acc = new Float32Array(1536);
    this.accLen = 0;
    this.enabled = true;
    this.port.onmessage = (e) => {
      if (!e.data) return;
      if (typeof e.data.frameLen === 'number') this.frameLen = Math.max(256, Math.min(1536, e.data.frameLen));
      if (typeof e.data.enabled === 'boolean') this.enabled = e.data.enabled;
    };
  }

  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch || !this.enabled) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc[this.accLen++] = ch[i];
      if (this.accLen >= this.frameLen) {
        const copy = new Float32Array(this.accLen);
        copy.set(this.acc.subarray(0, this.accLen));
        this.port.postMessage(copy, [copy.buffer]);
        this.accLen = 0;
      }
    }
    return true;
  }
}

registerProcessor('qh-audio-player-worklet', QhAudioPlayerWorklet);
registerProcessor('qh-audio-capture-worklet', QhAudioCaptureWorklet);
`;

async function ensureWorkletsRegistered(ctx: AudioContext): Promise<boolean> {
  if (registeredWorklets.has(ctx)) return true;
  if (!('audioWorklet' in ctx) || !ctx.audioWorklet || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    return false;
  }
  const existing = pendingWorkletLoads.get(ctx);
  if (existing) return existing;

  const p = (async () => {
    try {
      const blob = new Blob([WORKLET_PROCESSOR_CODE], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      try {
        await ctx.audioWorklet.addModule(url);
        registeredWorklets.add(ctx);
        return true;
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch {
      return false;
    }
  })();

  pendingWorkletLoads.set(ctx, p);
  return p;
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
  fracPos: number;
}

export class WsMediaAudioPlayer {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletReady = false;
  private workletInitializing = false;
  private processor: ScriptProcessorNode | null = null;
  private silentSource: GainNode | null = null;
  private peerQueues = new Map<string, PeerAudioQueue>();
  private onBlockedChange?: (blocked: boolean) => void;
  private globalMuted = false;
  private weakNetwork = false;

  constructor(onBlockedChange?: (blocked: boolean) => void) {
    this.onBlockedChange = onBlockedChange;
  }

  setNetworkTier(tier: NetworkTier) {
    this.weakNetwork = tier === 'weak';
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'tier', weak: this.weakNetwork });
    }
  }

  private ensurePipeline(): AudioContext | null {
    if (typeof window === 'undefined') return null;

    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = getSharedAudioContext();
      this.processor = null;
      this.workletNode = null;
      this.workletReady = false;
      this.workletInitializing = false;
      this.silentSource = null;
    }
    if (!this.ctx) return null;

    // Prefer off-main-thread AudioWorkletNode so React UI / video paints NEVER stutter voice
    if (!this.workletReady && !this.workletInitializing && 'audioWorklet' in this.ctx) {
      this.workletInitializing = true;
      const targetCtx = this.ctx;
      ensureWorkletsRegistered(targetCtx).then((ok) => {
        this.workletInitializing = false;
        if (!ok || this.ctx !== targetCtx || targetCtx.state === 'closed') return;
        try {
          const node = new AudioWorkletNode(targetCtx, 'qh-audio-player-worklet', {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [1],
          });
          node.connect(targetCtx.destination);
          node.port.postMessage({ type: 'mute', muted: this.globalMuted });
          node.port.postMessage({ type: 'tier', weak: this.weakNetwork });
          this.workletNode = node;
          this.workletReady = true;
          // Tear down fallback ScriptProcessor once AudioWorklet seamlessly takes over
          if (this.processor) {
            try {
              this.processor.disconnect();
              this.silentSource?.disconnect();
            } catch {}
            this.processor = null;
            this.silentSource = null;
          }
        } catch {}
      });
    }

    // Immediate zero-wait ScriptProcessorNode (512 samples = ~10.6ms @ 48kHz) until Worklet finishes booting
    if (!this.workletReady && !this.processor) {
      try {
        const ctx = this.ctx;
        const processor = ctx.createScriptProcessor(512, 1, 1);
        const silentInput = ctx.createGain();
        silentInput.gain.value = 0;

        const outSampleRate = ctx.sampleRate || 48000;
        const fadeLen = Math.round(outSampleRate * 0.006);

        processor.onaudioprocess = (ev) => {
          const out = ev.outputBuffer.getChannelData(0);
          out.fill(0);
          const nowMs = Date.now();
          const baseJitter = Math.round(outSampleRate * (this.weakNetwork ? 0.045 : 0.025));
          const adaptiveJitter = Math.round(outSampleRate * (this.weakNetwork ? 0.095 : 0.065));
          const catchupThreshold = Math.round(outSampleRate * (this.weakNetwork ? 0.14 : 0.10));
          const maxBufferSamples = Math.round(outSampleRate * 0.28);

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
              nowMs - q.lastUnderrunAt < 3500 ? adaptiveJitter : baseJitter;

            if (!q.primed) {
              if (q.bufferedSamples >= neededPrime || (q.bufferedSamples > 0 && nowMs - q.lastChunkAt > 38)) {
                q.primed = true;
                q.fadeInRemaining = q.midStreamGapSamples > 0 ? fadeLen : 0;
              } else {
                continue;
              }
            }

            if (q.bufferedSamples > maxBufferSamples) {
              const trim = q.bufferedSamples - adaptiveJitter;
              q.readPos = (q.readPos + trim) % q.capacity;
              q.bufferedSamples -= trim;
              q.fadeInRemaining = fadeLen;
            }

            if (q.bufferedSamples === 0) {
              q.primed = false;
              if (nowMs - q.lastChunkAt < 250) {
                q.lastUnderrunAt = nowMs;
              }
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
            const step = q.bufferedSamples > catchupThreshold ? 1.05 : 1.0;

            for (let i = 0; i < out.length; i++) {
              if (q.bufferedSamples <= 0) {
                q.primed = false;
                if (nowMs - q.lastChunkAt < 180) q.lastUnderrunAt = nowMs;
                let s = q.lastSample;
                for (let k = i; k < out.length; k++) {
                  s *= 0.88;
                  out[k] += s;
                }
                q.lastSample = s;
                break;
              }

              let sample = q.buffer[q.readPos];
              if (step > 1.0 && q.bufferedSamples > 1) {
                const nextIdx = (q.readPos + 1) % q.capacity;
                sample += (q.buffer[nextIdx] - sample) * q.fracPos;
              }
              q.fracPos += step;
              const adv = Math.floor(q.fracPos);
              if (adv > 0) {
                const actualAdv = Math.min(adv, q.bufferedSamples);
                q.readPos = (q.readPos + actualAdv) % q.capacity;
                q.bufferedSamples -= actualAdv;
                q.fracPos -= adv;
              }

              if (q.fadeInRemaining > 0) {
                sample *= (fadeLen - q.fadeInRemaining + 1) / fadeLen;
                q.fadeInRemaining--;
              }
              if (q.bufferedSamples > 0 && q.bufferedSamples < fadeLen) {
                sample *= q.bufferedSamples / fadeLen;
              }

              q.lastSample = sample;
              out[i] += sample;
            }
          }

          for (let i = 0; i < out.length; i++) {
            const v = out[i];
            if (v > 0.9 || v < -0.9) {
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

  private enqueueSamples(peerId: string, int16: Int16Array, sampleRate: number, isMuted: boolean) {
    this.globalMuted = isMuted;
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'mute', muted: isMuted });
    }
    if (isMuted || int16.length === 0) return;

    const ctx = this.ensurePipeline();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().then(() => this.onBlockedChange?.(false)).catch(() => this.onBlockedChange?.(true));
    }

    const outSampleRate = ctx.sampleRate || 48000;
    const ratio = outSampleRate / Math.max(4000, sampleRate);
    const resampledLen = Math.max(1, Math.round(int16.length * ratio));
    const resampled = new Float32Array(resampledLen);

    for (let i = 0; i < resampledLen; i++) {
      const srcPos = i / ratio;
      const idx0 = Math.min(int16.length - 1, Math.floor(srcPos));
      const idx1 = Math.min(int16.length - 1, idx0 + 1);
      const frac = srcPos - idx0;
      const s0 = int16[idx0] / 32768;
      const s1 = int16[idx1] / 32768;
      resampled[i] = s0 + (s1 - s0) * frac;
    }

    if (this.workletReady && this.workletNode) {
      this.workletNode.port.postMessage({ type: 'chunk', peerId, samples: resampled }, [resampled.buffer]);
      return;
    }

    let q = this.peerQueues.get(peerId);
    if (!q) {
      const capacity = Math.round(outSampleRate * 1.5);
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
        fracPos: 0,
      };
      this.peerQueues.set(peerId, q);
    }
    q.lastChunkAt = Date.now();

    for (let i = 0; i < resampled.length; i++) {
      if (q.bufferedSamples >= q.capacity) {
        q.readPos = (q.readPos + 1) % q.capacity;
        q.bufferedSamples--;
      }
      q.buffer[q.writePos] = resampled[i];
      q.writePos = (q.writePos + 1) % q.capacity;
      q.bufferedSamples++;
    }
  }

  /**
   * Decodes compact binary downlink frame:
   * [0x02, peerIdLen(uint8), ...peerIdUtf8, sampleRateLo, sampleRateHi, ...adpcmBytes]
   */
  playBinaryFrame(
    packet: ArrayBuffer | Uint8Array,
    shouldIgnorePeer?: (senderPeerId: string) => boolean,
    isMuted = false
  ): string | null {
    const bytes = packet instanceof Uint8Array ? packet : new Uint8Array(packet);
    if (bytes.length < 10 || bytes[0] !== WS_BIN_AUDIO_DOWN) return null;

    const peerLen = bytes[1];
    const headerEnd = 2 + peerLen + 2;
    if (peerLen === 0 || bytes.length <= headerEnd) return null;

    const senderPeerId = new TextDecoder().decode(bytes.subarray(2, 2 + peerLen));
    if (shouldIgnorePeer?.(senderPeerId)) return senderPeerId;

    const sr = bytes[2 + peerLen] | (bytes[3 + peerLen] << 8);
    const adpcmBytes = bytes.subarray(headerEnd);
    const int16 = decodeImaAdpcm(adpcmBytes);
    if (int16.length > 0) {
      this.enqueueSamples(senderPeerId, int16, sr || 16000, isMuted);
    }
    return senderPeerId;
  }

  playChunk(peerId: string, payloadBase64: string, sampleRate = 16000, isMuted = false, codec: 'pcm16' | 'adpcm' = 'pcm16') {
    this.globalMuted = isMuted;
    if (isMuted || !payloadBase64) return;
    try {
      const rawBytes = base64ToUint8(payloadBase64);
      const int16 =
        codec === 'adpcm'
          ? decodeImaAdpcm(rawBytes)
          : new Int16Array(rawBytes.buffer, rawBytes.byteOffset, Math.floor(rawBytes.byteLength / 2));
      this.enqueueSamples(peerId, int16, sampleRate, isMuted);
    } catch {}
  }

  dispose() {
    this.peerQueues.clear();
    try {
      this.workletNode?.port.postMessage({ type: 'clear' });
      this.workletNode?.disconnect();
      this.processor?.disconnect();
      this.silentSource?.disconnect();
    } catch {}
    this.workletNode = null;
    this.workletReady = false;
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
  getNetworkTier?: () => NetworkTier;
  isVoiceOnlyMode?: () => boolean;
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
  private captureWorklet: AudioWorkletNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private muteGain: GainNode | null = null;
  private attachedTrackId: string | null = null;
  private lastVoiceActivityAt = 0;
  private adpcmStepIndex = 0;
  private prevIn = 0;
  private prevHp = 0;
  private agcGain = 1.15;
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
    if (this.opts.isVoiceOnlyMode?.()) return;
    if (this.opts.shouldSendVideo && !this.opts.shouldSendVideo()) return;
    if (!this.opts.isVideoEnabled()) return;

    const tier = this.opts.getNetworkTier?.() || 'moderate';
    const ws = this.opts.getWs();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    const now = performance.now();
    // Yield video relay immediately on weak connections or whenever voice socket has any backlog
    const maxBufferedForVideo = tier === 'weak' ? 512 : now - this.lastAudioSentAt < 140 ? 900 : 3072;
    if (ws.bufferedAmount > maxBufferedForVideo) return;
    const sendingAudioNow = Boolean(this.opts.isMicEnabled() && (!this.opts.shouldSendAudio || this.opts.shouldSendAudio()));
    const minInterval = tier === 'weak' ? 2400 : sendingAudioNow ? 1100 : 750;
    if (now - this.lastVideoSentAt < minInterval) return;

    const videoEl = this.resolveReadyVideoElement();
    if (!videoEl) return;

    try {
      if (!this.canvas) {
        this.canvas = document.createElement('canvas');
      }
      const targetW = tier === 'weak' ? 176 : sendingAudioNow ? 224 : 320;
      const ratio = videoEl.videoHeight > 0 ? videoEl.videoHeight / videoEl.videoWidth : 0.75;
      const targetH = Math.max(100, Math.round(targetW * ratio));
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
      const jpegQ = tier === 'weak' ? 0.14 : sendingAudioNow ? 0.18 : 0.25;
      const frame = this.canvas.toDataURL('image/jpeg', jpegQ);
      if (frame.length > (tier === 'weak' ? 7500 : 14000) && sendingAudioNow) return;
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

  private encodeAndSendInputFrame(input: Float32Array, srcRate: number) {
    if (!this.running || !this.opts.isMicEnabled()) return;
    if (this.opts.shouldSendAudio && !this.opts.shouldSendAudio()) return;

    const ws = this.opts.getWs();
    const tier = this.opts.getNetworkTier?.() || 'moderate';
    // Keep socket backlog tiny (~200-400ms max) so voice NEVER builds multi-second latency on weak 2G/3G
    const maxWsBacklog = tier === 'weak' ? 12_000 : 28_000;
    if (!ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > maxWsBacklog) return;

    const targetRate =
      tier === 'weak'
        ? Math.min(srcRate, 8000) // ~34 kbps binary ADPCM on ultra-weak 2G/3G
        : tier === 'moderate'
        ? Math.min(srcRate, 12000) // ~50 kbps binary ADPCM
        : Math.min(srcRate, 16000); // ~66 kbps wideband ADPCM

    const ratio = srcRate / targetRate;
    const outLen = Math.floor(input.length / ratio);
    if (outLen <= 0) return;

    const pcm16 = new Int16Array(outLen);
    const hpAlpha = Math.exp((-2 * Math.PI * 80) / srcRate);
    let energySum = 0;
    let peak = 0;

    for (let i = 0; i < outLen; i++) {
      const startIdx = Math.floor(i * ratio);
      const endIdx = Math.min(input.length, Math.max(startIdx + 1, Math.floor((i + 1) * ratio)));
      let acc = 0;
      for (let j = startIdx; j < endIdx; j++) {
        const x = input[j];
        const hp = hpAlpha * (this.prevHp + x - this.prevIn);
        this.prevIn = x;
        this.prevHp = hp;
        acc += hp;
      }
      const raw = acc / (endIdx - startIdx);
      const absRaw = Math.abs(raw);
      energySum += absRaw;
      if (absRaw > peak) peak = absRaw;

      // Soft adaptive AGC lifts soft voices clearly while preventing loud clipping
      const leveled = Math.tanh(raw * this.agcGain);
      pcm16[i] = leveled < 0 ? leveled * 0x8000 : leveled * 0x7fff;
    }

    const avgEnergy = energySum / outLen;
    if (peak > 0.008) {
      const desiredGain = Math.max(1.0, Math.min(2.6, 0.36 / peak));
      this.agcGain = this.agcGain * 0.88 + desiredGain * 0.12;
    }

    const nowMs = performance.now();
    if (avgEnergy >= 0.00015 || peak >= 0.0012) {
      this.lastVoiceActivityAt = nowMs;
    }
    // Shorter silence hangover on weak links saves mobile data & avoids idle congestion
    const hangoverMs = tier === 'weak' ? 1400 : 2200;
    if (nowMs - this.lastVoiceActivityAt > hangoverMs) return;

    const { bytes: adpcmBytes, endStepIndex } = encodeImaAdpcm(pcm16, this.adpcmStepIndex);
    this.adpcmStepIndex = endStepIndex;
    if (adpcmBytes.length === 0) return;

    // Compact binary frame: [WS_BIN_AUDIO_UP, srLo, srHi, ...adpcmBytes]
    const packet = new Uint8Array(3 + adpcmBytes.length);
    packet[0] = WS_BIN_AUDIO_UP;
    packet[1] = targetRate & 0xff;
    packet[2] = (targetRate >> 8) & 0xff;
    packet.set(adpcmBytes, 3);

    this.lastAudioSentAt = nowMs;
    ws.send(packet);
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

    if (this.attachedTrackId === activeTrackId && this.audioCtx && (this.captureWorklet || this.processor)) {
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      if (this.captureWorklet) {
        const tier = this.opts.getNetworkTier?.() || 'moderate';
        this.captureWorklet.port.postMessage({ frameLen: tier === 'weak' ? 1024 : 768 });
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
      const muteGain = ctx.createGain();
      muteGain.gain.value = 0;

      const srcRate = ctx.sampleRate || 48000;
      this.audioSource = source;
      this.muteGain = muteGain;

      // Try off-main-thread AudioWorklet capture first
      const processor = ctx.createScriptProcessor(1024, 1, 1);
      processor.onaudioprocess = (ev) => {
        if (this.captureWorklet) return;
        this.encodeAndSendInputFrame(ev.inputBuffer.getChannelData(0), srcRate);
      };

      source.connect(processor);
      processor.connect(muteGain);
      muteGain.connect(ctx.destination);
      this.processor = processor;

      if ('audioWorklet' in ctx) {
        ensureWorkletsRegistered(ctx).then((ok) => {
          if (!ok || !this.running || this.audioCtx !== ctx || this.attachedTrackId !== activeTrackId) return;
          try {
            const capNode = new AudioWorkletNode(ctx, 'qh-audio-capture-worklet', {
              numberOfInputs: 1,
              numberOfOutputs: 0,
            });
            const tier = this.opts.getNetworkTier?.() || 'moderate';
            capNode.port.postMessage({ frameLen: tier === 'weak' ? 1024 : 768, enabled: true });
            capNode.port.onmessage = (e) => {
              if (e.data instanceof Float32Array) {
                this.encodeAndSendInputFrame(e.data, srcRate);
              }
            };
            source.connect(capNode);
            this.captureWorklet = capNode;
            if (this.processor) {
              try {
                this.processor.disconnect();
              } catch {}
              this.processor = null;
            }
          } catch {}
        });
      }
    } catch {}
  }

  private teardownAudio() {
    try {
      this.captureWorklet?.disconnect();
      this.processor?.disconnect();
      this.audioSource?.disconnect();
      this.muteGain?.disconnect();
    } catch {}
    this.captureWorklet = null;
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

export { uint8ToBase64, base64ToUint8 };
