import { create, type MessageInitShape } from '@bufbuild/protobuf';
import {
  GuestPublishMessageSchema,
  type GuestPublishMessage,
  type GuestSignal,
} from '../../viewer/src/gen/coordinator/v1/coordinator_pb';
import { coordinatorClient } from './rpcClient';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

// AudioWorklet that resamples from any host AudioContext sampleRate to exact 48 kHz mono Int16
// and emits 960-sample (20 ms) buffers over the MessagePort.
const PCM_WORKLET_SOURCE = `
class LivemapPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.targetRate = 48000;
    this.ratio = sampleRate / this.targetRate;
    this.phase = 0;
    this.lastSample = 0;
    this.outBuf = new Int16Array(960);
    this.outIdx = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;
    const ch1 = input.length > 1 ? input[1] : null;
    const len = ch0.length;

    while (this.phase < len) {
      const idx = Math.floor(this.phase);
      const frac = this.phase - idx;
      const s0 = idx === 0
        ? this.lastSample
        : (ch1 ? 0.5 * (ch0[idx - 1] + ch1[idx - 1]) : ch0[idx - 1]);
      const s1 = ch1 ? 0.5 * (ch0[idx] + ch1[idx]) : ch0[idx];
      const interp = s0 + (s1 - s0) * frac;
      const clamped = Math.max(-1, Math.min(1, interp));
      this.outBuf[this.outIdx++] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      if (this.outIdx >= 960) {
        const copy = new Int16Array(this.outBuf);
        this.port.postMessage(copy.buffer, [copy.buffer]);
        this.outIdx = 0;
      }
      this.phase += this.ratio;
    }
    this.phase -= len;
    this.lastSample = ch1 ? 0.5 * (ch0[len - 1] + ch1[len - 1]) : ch0[len - 1];
    return true;
  }
}
registerProcessor('livemap-pcm-capture', LivemapPcmCaptureProcessor);
`;

export interface GuestStudioCallbacks {
  onStateChange: (state: GuestStudioRuntimeState) => void;
  onLevelChange: (levelPct: number) => void;
  onError: (message: string) => void;
}

export interface GuestStudioRuntimeState {
  previewing: boolean;
  onAir: boolean;
  screenSharing: boolean;
  muted: boolean;
  peerCount: number;
  videoActive: boolean;
  audioActive: boolean;
  statusText: string;
}

interface RequestQueue {
  iterable: AsyncIterable<GuestPublishMessage>;
  push: (init: MessageInitShape<typeof GuestPublishMessageSchema>) => void;
  close: () => void;
}

function createPublishQueue(): RequestQueue {
  const buffer: GuestPublishMessage[] = [];
  let waiting: ((res: IteratorResult<GuestPublishMessage>) => void) | null = null;
  let closed = false;

  const push = (init: MessageInitShape<typeof GuestPublishMessageSchema>) => {
    if (closed) return;
    const msg = create(GuestPublishMessageSchema, init);
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve({ value: msg, done: false });
    } else {
      // Bound queued audio chunks so slow networks never bloat memory
      if (buffer.length > 24 && init.payload?.case === 'audio') {
        return;
      }
      buffer.push(msg);
    }
  };

  const close = () => {
    if (closed) return;
    closed = true;
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve({ value: undefined, done: true });
    }
  };

  const iterable: AsyncIterable<GuestPublishMessage> = {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<GuestPublishMessage>> {
          if (buffer.length > 0) {
            return Promise.resolve({ value: buffer.shift()!, done: false });
          }
          if (closed) {
            return Promise.resolve({ value: undefined, done: true });
          }
          return new Promise((resolve) => {
            waiting = resolve;
          });
        },
        return(): Promise<IteratorResult<GuestPublishMessage>> {
          close();
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };

  return { iterable, push, close };
}

export class GuestStudioPublisher {
  private readonly cb: GuestStudioCallbacks;
  private previewVideoEls = new Set<HTMLVideoElement>();
  private videoStream: MediaStream | null = null;
  private audioStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private analyser: AnalyserNode | null = null;
  private vuTimer: number | null = null;

  private peers = new Map<string, RTCPeerConnection>();
  private pendingIce = new Map<string, RTCIceCandidateInit[]>();
  private abortController: AbortController | null = null;
  private queue: RequestQueue | null = null;
  private publisherId = '';

  private previewing = false;
  private onAir = false;
  private screenSharing = false;
  private muted = false;
  private statusText = 'Preview off';

  constructor(cb: GuestStudioCallbacks) {
    this.cb = cb;
  }

  attachPreviewElement(el: HTMLVideoElement | null): void {
    if (!el) return;
    this.previewVideoEls.add(el);
    this.syncSinglePreviewElement(el);
  }

  getVideoStream(): MediaStream | null {
    return this.videoStream;
  }

  getState(): GuestStudioRuntimeState {
    return {
      previewing: this.previewing,
      onAir: this.onAir,
      screenSharing: this.screenSharing,
      muted: this.muted,
      peerCount: this.peers.size,
      videoActive: Boolean(this.videoStream?.getVideoTracks().some((t) => t.readyState === 'live')),
      audioActive: Boolean(this.audioStream?.getAudioTracks().some((t) => t.readyState === 'live')),
      statusText: this.statusText,
    };
  }

  private emitState(): void {
    this.cb.onStateChange(this.getState());
  }

  async listDevices(): Promise<{ cameras: MediaDeviceInfo[]; mics: MediaDeviceInfo[] }> {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return { cameras: [], mics: [] };
    }
    const all = await navigator.mediaDevices.enumerateDevices();
    return {
      cameras: all.filter((d) => d.kind === 'videoinput'),
      mics: all.filter((d) => d.kind === 'audioinput'),
    };
  }

  async startPreview(opts: {
    videoDeviceId?: string;
    audioDeviceId?: string;
    screenShare?: boolean;
    includeVideo?: boolean;
    includeAudio?: boolean;
  }): Promise<void> {
    if (!navigator.mediaDevices) {
      throw new Error('Camera and microphone require HTTPS (navigator.mediaDevices unavailable).');
    }

    const wantVideo = opts.includeVideo !== false;
    const wantAudio = opts.includeAudio !== false;

    let nextVideoStream: MediaStream | null = null;
    let nextAudioStream: MediaStream | null = null;

    if (wantVideo) {
      if (opts.screenShare) {
        nextVideoStream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30, max: 60 },
          },
          audio: false,
        });
        const vTrack = nextVideoStream.getVideoTracks()[0];
        if (vTrack) {
          vTrack.onended = () => {
            if (this.screenSharing) {
              this.screenSharing = false;
              if (!this.onAir) {
                this.stopPreview();
              } else {
                this.statusText = 'Screen share ended';
                this.emitState();
              }
            }
          };
        }
      } else {
        nextVideoStream = await navigator.mediaDevices.getUserMedia({
          video: {
            deviceId: opts.videoDeviceId ? { exact: opts.videoDeviceId } : undefined,
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30, max: 60 },
          },
          audio: false,
        });
      }
    }

    if (wantAudio) {
      try {
        nextAudioStream = await navigator.mediaDevices.getUserMedia({
          video: false,
          audio: {
            deviceId: opts.audioDeviceId ? { exact: opts.audioDeviceId } : undefined,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            sampleRate: 48000,
            channelCount: 1,
          },
        });
      } catch (err) {
        if (!wantVideo) throw err;
        this.cb.onError(`Microphone unavailable (${(err as Error)?.message || err}); continuing video-only.`);
      }
    }

    // Swap old tracks cleanly; if already On Air, hot-swap video track across all peers!
    this.stopVideoTracks();
    this.videoStream = nextVideoStream;
    this.screenSharing = Boolean(opts.screenShare && nextVideoStream);

    if (nextAudioStream || !wantAudio) {
      await this.teardownAudioGraph();
      this.stopAudioTracks();
      this.audioStream = nextAudioStream;
      if (this.audioStream) {
        await this.setupAudioGraph(this.audioStream);
      }
    }

    this.previewing = Boolean(this.videoStream || this.audioStream);
    this.syncPreviewElement();

    if (this.onAir) {
      const nextTrack = this.videoStream?.getVideoTracks()[0] ?? null;
      if (nextTrack) {
        for (const pc of this.peers.values()) {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (sender) {
            void sender.replaceTrack(nextTrack).catch(() => {});
          }
        }
      }
      this.statusText = `ON AIR · ${this.peers.size} viewer${this.peers.size === 1 ? '' : 's'}`;
    } else {
      this.statusText = this.previewing ? 'Preview ready (off air)' : 'Preview off';
    }
    this.emitState();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.emitState();
  }

  async goOnAir(opts: {
    videoDeviceId?: string;
    audioDeviceId?: string;
    screenShare?: boolean;
    includeVideo?: boolean;
    includeAudio?: boolean;
  }): Promise<void> {
    if (this.onAir) return;
    if (!this.previewing) {
      await this.startPreview(opts);
    }
    if (!this.videoStream && !this.audioStream) {
      throw new Error('Select a camera, screen share, or microphone before going on air.');
    }

    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume().catch(() => {});
    }

    this.publisherId =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `pub-${Date.now()}`;
    this.onAir = true;
    this.statusText = 'Connecting to viewers...';
    this.emitState();

    const queue = createPublishQueue();
    const ac = new AbortController();
    this.queue = queue;
    this.abortController = ac;

    queue.push({
      payload: {
        case: 'hello',
        value: {
          publisherId: this.publisherId,
          videoActive: Boolean(this.videoStream?.getVideoTracks().length),
          audioActive: Boolean(this.audioStream?.getAudioTracks().length),
        },
      },
    });

    void this.runPublishLoop(queue, ac);
  }

  stopOnAir(): void {
    if (!this.onAir && !this.queue) return;
    this.onAir = false;
    this.closeAllPeers();
    this.queue?.close();
    this.queue = null;
    this.abortController?.abort();
    this.abortController = null;
    this.publisherId = '';
    this.statusText = this.previewing ? 'Preview ready (off air)' : 'Preview off';
    this.emitState();
  }

  stopPreview(): void {
    this.stopOnAir();
    void this.teardownAudioGraph();
    this.stopVideoTracks();
    this.stopAudioTracks();
    this.previewing = false;
    this.screenSharing = false;
    this.syncPreviewElement();
    this.statusText = 'Preview off';
    this.cb.onLevelChange(0);
    this.emitState();
  }

  private async runPublishLoop(queue: RequestQueue, ac: AbortController): Promise<void> {
    try {
      const stream = coordinatorClient.guestPublishChannel(queue.iterable, {
        signal: ac.signal,
      });
      for await (const sig of stream) {
        if (!this.onAir || this.queue !== queue) break;
        await this.handleSignal(sig);
      }
    } catch (err) {
      if (this.onAir && !ac.signal.aborted) {
        this.cb.onError(`On-Air channel disconnected: ${(err as Error)?.message || err}`);
      }
    } finally {
      if (this.queue === queue) {
        this.stopOnAir();
      }
    }
  }

  private async handleSignal(sig: GuestSignal): Promise<void> {
    const sid = sig.viewerSessionId;
    if (!sid) return;

    if (sig.kind === 'viewer_joined') {
      await this.createOfferForViewer(sid);
      return;
    }

    if (sig.kind === 'viewer_left') {
      this.closePeer(sid);
      this.statusText = `ON AIR · ${this.peers.size} viewer${this.peers.size === 1 ? '' : 's'}`;
      this.emitState();
      return;
    }

    if (sig.kind === 'answer') {
      const pc = this.peers.get(sid);
      if (!pc) return;
      try {
        const desc = JSON.parse(sig.payloadJson) as RTCSessionDescriptionInit;
        await pc.setRemoteDescription(desc);
        const queued = this.pendingIce.get(sid) ?? [];
        this.pendingIce.delete(sid);
        for (const cand of queued) {
          await pc.addIceCandidate(cand).catch(() => {});
        }
      } catch (err) {
        console.warn('[GuestStudio] Failed to apply answer:', err);
      }
      return;
    }

    if (sig.kind === 'ice') {
      try {
        const cand = JSON.parse(sig.payloadJson) as RTCIceCandidateInit;
        const pc = this.peers.get(sid);
        if (pc && pc.remoteDescription) {
          await pc.addIceCandidate(cand);
        } else {
          const arr = this.pendingIce.get(sid) ?? [];
          arr.push(cand);
          this.pendingIce.set(sid, arr);
        }
      } catch {
        // ignore invalid ICE
      }
    }
  }

  private async createOfferForViewer(sid: string): Promise<void> {
    this.closePeer(sid);
    const vTrack = this.videoStream?.getVideoTracks()[0];
    if (!vTrack || !this.queue) {
      return;
    }

    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.peers.set(sid, pc);
    this.pendingIce.delete(sid);

    const sender = pc.addTrack(vTrack, this.videoStream!);
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = 4_500_000;
      await sender.setParameters(params);
    } catch {
      // optional bitrate cap
    }

    pc.onicecandidate = (ev) => {
      if (!ev.candidate || !this.queue) return;
      this.queue.push({
        payload: {
          case: 'signal',
          value: {
            publisherId: this.publisherId,
            viewerSessionId: sid,
            kind: 'ice',
            payloadJson: JSON.stringify(ev.candidate.toJSON()),
          },
        },
      });
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.closePeer(sid);
      }
      if (this.onAir) {
        this.statusText = `ON AIR · ${this.peers.size} viewer${this.peers.size === 1 ? '' : 's'}`;
        this.emitState();
      }
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.queue.push({
        payload: {
          case: 'signal',
          value: {
            publisherId: this.publisherId,
            viewerSessionId: sid,
            kind: 'offer',
            payloadJson: JSON.stringify(offer),
          },
        },
      });
      this.statusText = `ON AIR · ${this.peers.size} viewer${this.peers.size === 1 ? '' : 's'}`;
      this.emitState();
    } catch (err) {
      console.warn('[GuestStudio] Failed to create offer:', err);
      this.closePeer(sid);
    }
  }

  private closePeer(sid: string): void {
    this.pendingIce.delete(sid);
    const pc = this.peers.get(sid);
    if (!pc) return;
    this.peers.delete(sid);
    try {
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.close();
    } catch {
      // ignore
    }
  }

  private closeAllPeers(): void {
    for (const sid of Array.from(this.peers.keys())) {
      this.closePeer(sid);
    }
  }

  private syncSinglePreviewElement(el: HTMLVideoElement): void {
    if (this.videoStream) {
      if (el.srcObject !== this.videoStream) {
        el.srcObject = this.videoStream;
      }
      el.muted = true;
      void el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }

  private syncPreviewElement(): void {
    for (const el of this.previewVideoEls) {
      this.syncSinglePreviewElement(el);
    }
  }

  private stopVideoTracks(): void {
    if (!this.videoStream) return;
    for (const t of this.videoStream.getTracks()) {
      t.stop();
    }
    this.videoStream = null;
  }

  private stopAudioTracks(): void {
    if (!this.audioStream) return;
    for (const t of this.audioStream.getTracks()) {
      t.stop();
    }
    this.audioStream = null;
  }

  private async setupAudioGraph(stream: MediaStream): Promise<void> {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx({ sampleRate: 48000 });
    this.audioCtx = ctx;

    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    this.analyser = analyser;

    const timeData = new Float32Array(analyser.fftSize);
    this.vuTimer = window.setInterval(() => {
      if (!this.analyser) return;
      if (this.muted) {
        this.cb.onLevelChange(0);
        return;
      }
      this.analyser.getFloatTimeDomainData(timeData);
      let sum = 0;
      for (let i = 0; i < timeData.length; i++) {
        sum += timeData[i] * timeData[i];
      }
      const rms = Math.sqrt(sum / timeData.length);
      const db = rms > 1e-5 ? 20 * Math.log10(rms) : -60;
      const pct = Math.max(0, Math.min(100, Math.round(((db + 54) / 54) * 100)));
      this.cb.onLevelChange(pct);
    }, 55);

    if (ctx.audioWorklet) {
      const blobUrl = URL.createObjectURL(
        new Blob([PCM_WORKLET_SOURCE], { type: 'application/javascript' }),
      );
      try {
        await ctx.audioWorklet.addModule(blobUrl);
        const node = new AudioWorkletNode(ctx, 'livemap-pcm-capture', {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: 1,
        });
        node.port.onmessage = (ev: MessageEvent<ArrayBuffer>) => {
          if (!this.onAir || !this.queue || this.muted) return;
          this.queue.push({
            payload: {
              case: 'audio',
              value: {
                pcmS16le: new Uint8Array(ev.data),
                sampleRate: 48000,
                channels: 1,
              },
            },
          });
        };
        src.connect(node);
        this.workletNode = node;
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    }
  }

  private async teardownAudioGraph(): Promise<void> {
    if (this.vuTimer !== null) {
      window.clearInterval(this.vuTimer);
      this.vuTimer = null;
    }
    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch {
        // ignore
      }
      this.workletNode = null;
    }
    this.analyser = null;
    if (this.audioCtx) {
      try {
        await this.audioCtx.close();
      } catch {
        // ignore
      }
      this.audioCtx = null;
    }
  }
}
