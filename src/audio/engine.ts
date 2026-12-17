import type { Track } from '../types';
import {
  MASTER_GAIN,
  createTrackChain,
  disposeChain,
  updateChain,
  type TrackChain,
} from './graph';
import { concatFloat32 } from './wav';
import workletUrl from './pcm-recorder-worklet.js?url';

export type EngineState = 'stopped' | 'playing' | 'paused' | 'starting' | 'recording' | 'finalizing';
export type PausedMode = 'playback' | 'recording' | null;

export interface LoopRegion {
  enabled: boolean;
  start: number;
  end: number;
  clipId: string | null;
}

export interface TakeResult {
  trackId: string;
  channels: Float32Array[];
  sampleRate: number;
  duration: number;
  start: number;
  interrupted: boolean;
  note?: string;
}

export interface EngineCallbacks {
  onChange: () => void;
  onTakeReady: (take: TakeResult) => Promise<void> | void;
  onError: (message: string) => void;
  onTakeDiscarded: (message: string) => void;
  onLoopDisabled: () => void;
}

const MIC_GUIDANCE =
  'Recording needs microphone access. Open this page with an https:// address in a current browser.';

class CaptureSession {
  readonly chunks: Float32Array[][] = [];
  private total = 0;
  private hasStopped = false;
  private resolveDone!: () => void;
  readonly done: Promise<void>;
  source: MediaStreamAudioSourceNode | null = null;
  sink: GainNode | null = null;
  analyser: AnalyserNode | null = null;
  micTrack: MediaStreamTrack | null = null;

  constructor(
    readonly channels: number,
    readonly sampleRate: number,
    readonly node: AudioWorkletNode,
  ) {
    for (let c = 0; c < channels; c++) this.chunks.push([]);
    this.done = new Promise<void>((resolve) => {
      this.resolveDone = resolve;
    });
    this.node.port.onmessage = (event: MessageEvent) => {
      const msg = event.data as { type?: string; channels?: Float32Array[] };
      if (msg.type === 'data' && msg.channels) {
        for (let c = 0; c < this.channels; c++) {
          const part = msg.channels[c];
          if (part && part.length) {
            this.chunks[c].push(part);
            if (c === 0) this.total += part.length;
          }
        }
      } else if (msg.type === 'stopped') {
        this.resolveDone();
      }
    };
  }

  get sampleCount(): number {
    return this.total;
  }

  startAt(startFrame: number): void {
    this.node.port.postMessage({ type: 'start', startFrame });
  }

  pause(): void {
    this.node.port.postMessage({ type: 'pause' });
  }

  async stop(): Promise<Float32Array[]> {
    if (!this.hasStopped) {
      this.hasStopped = true;
      try {
        this.node.port.postMessage({ type: 'stop' });
      } catch {
        this.resolveDone();
      }
    }
    await this.done;
    return this.chunks.map((parts) => concatFloat32(parts, this.total));
  }
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private chains = new Map<string, TrackChain>();
  private tracks: Track[] = [];
  private buffers = new Map<string, AudioBuffer>();

  state: EngineState = 'stopped';
  pausedMode: PausedMode = null;
  playhead = 0;
  loop: LoopRegion = { enabled: false, start: 0, end: 0, clipId: null };

  private startPos = 0;
  private startCtxTime = 0;
  private recordStartPos = 0;
  private recordTrackId: string | null = null;
  private playSessionStart = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private endTimer: number | null = null;
  private playToken = 0;
  private opToken = 0;
  private loopBoundaryCtx = 0;
  private loopScheduledUntil = 0;

  private auditionTrackId: string | null = null;
  private workletLoaded = false;

  private capture: CaptureSession | null = null;
  private micStream: MediaStream | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private levelBuffer: Float32Array<ArrayBuffer> | null = null;
  private finalizing = false;

  constructor(private callbacks: EngineCallbacks) {}

  // ---------------------------------------------------------------- context

  getContext(): AudioContext {
    if (!this.ctx) {
      const Ctor: typeof AudioContext | undefined =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) {
        throw new Error('This browser does not support the Web Audio API. Use a current version of Chrome, Edge, Firefox or Safari.');
      }
      this.ctx = new Ctor({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.gain.value = MASTER_GAIN;
      this.master.connect(this.ctx.destination);
      this.syncGraph();
    }
    return this.ctx;
  }

  private async resumeContext(): Promise<AudioContext> {
    const ctx = this.getContext();
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // The next user gesture can try again.
      }
    }
    return ctx;
  }

  // ------------------------------------------------------------------ graph

  setTracks(tracks: Track[]): void {
    this.tracks = tracks;
    if (this.ctx && this.master) this.syncGraph();
  }

  private syncGraph(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const ids = new Set(this.tracks.map((t) => t.id));
    for (const [id, chain] of [...this.chains]) {
      if (!ids.has(id)) {
        disposeChain(chain);
        this.chains.delete(id);
      }
    }
    for (const track of this.tracks) {
      let chain = this.chains.get(track.id);
      if (!chain) {
        chain = createTrackChain(ctx, track, master);
        this.chains.set(track.id, chain);
      } else {
        updateChain(ctx, chain, track, false);
      }
    }
    if (this.auditionTrackId && !this.tracks.some((t) => t.id === this.auditionTrackId)) {
      this.auditionTrackId = null;
    }
    this.applyMix();
  }

  updateTrack(track: Track): void {
    const chain = this.chains.get(track.id);
    if (chain && this.ctx) updateChain(this.ctx, chain, track, true);
    this.applyMix();
  }

  private applyMix(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const anySolo = this.tracks.some((t) => t.solo);
    for (const track of this.tracks) {
      const chain = this.chains.get(track.id);
      if (!chain) continue;
      let audible: boolean;
      if (this.auditionTrackId) audible = track.id === this.auditionTrackId;
      else audible = !track.mute && (!anySolo || track.solo);
      const target = audible ? 1 : 0;
      try {
        const now = ctx.currentTime;
        chain.gate.gain.cancelScheduledValues(now);
        chain.gate.gain.setTargetAtTime(target, now, 0.012);
      } catch {
        chain.gate.gain.value = target;
      }
    }
  }

  setAudioBuffers(map: Map<string, AudioBuffer>): void {
    this.buffers = map;
  }

  addAudioBuffer(id: string, buffer: AudioBuffer): void {
    this.buffers.set(id, buffer);
  }

  // ---------------------------------------------------------------- helpers

  getLoop(): LoopRegion {
    return { ...this.loop };
  }

  getAuditionTrackId(): string | null {
    return this.auditionTrackId;
  }

  getRecordTrackId(): string | null {
    return this.recordTrackId;
  }

  getRecordStart(): number {
    return this.recordStartPos;
  }

  getTimelineEnd(): number {
    let end = 0;
    for (const track of this.tracks) {
      for (const clip of track.clips) {
        const e = clip.start + Math.max(0, clip.sourceEnd - clip.sourceStart);
        if (e > end) end = e;
      }
    }
    return end;
  }

  getPosition(): number {
    const ctx = this.ctx;
    if (!ctx) return this.playhead;
    if (this.state === 'playing' && this.loop.enabled) {
      const now = ctx.currentTime;
      if (now < this.loopBoundaryCtx) {
        return Math.max(0, this.startPos + Math.max(0, now - this.startCtxTime));
      }
      const len = this.loop.end - this.loop.start;
      if (len <= 0.01) return this.startPos;
      return this.loop.start + ((now - this.loopBoundaryCtx) % len);
    }
    if (this.state === 'playing' || this.state === 'recording') {
      return Math.max(0, this.startPos + Math.max(0, ctx.currentTime - this.startCtxTime));
    }
    return this.playhead;
  }

  getRecordElapsed(): number {
    if (this.state === 'recording') return Math.max(0, this.getPosition() - this.recordStartPos);
    if (this.state === 'paused' && this.pausedMode === 'recording') {
      return Math.max(0, this.playhead - this.recordStartPos);
    }
    return 0;
  }

  getLevel(): number {
    if (this.state !== 'recording') return 0;
    const analyser = this.micAnalyser;
    const buf = this.levelBuffer;
    if (!analyser || !buf) return 0;
    try {
      analyser.getFloatTimeDomainData(buf);
    } catch {
      return 0;
    }
    let peak = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = buf[i] < 0 ? -buf[i] : buf[i];
      if (v > peak) peak = v;
    }
    return Math.min(1, peak);
  }

  private notify(): void {
    this.callbacks.onChange();
  }

  private clearEndTimer(): void {
    if (this.endTimer !== null) {
      window.clearTimeout(this.endTimer);
      this.endTimer = null;
    }
    this.playToken++;
  }

  private stopSourcesOnly(): void {
    for (const node of this.sources) {
      try {
        node.onended = null;
        node.stop();
      } catch {
        // Already stopped.
      }
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    this.sources.clear();
  }

  private scheduleClips(from: number, to: number, baseCtxTime: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    for (const track of this.tracks) {
      const chain = this.chains.get(track.id);
      if (!chain) continue;
      for (const clip of track.clips) {
        const clipStart = clip.start;
        const clipEnd = clip.start + Math.max(0, clip.sourceEnd - clip.sourceStart);
        const segStart = Math.max(clipStart, from);
        const segEnd = Math.min(clipEnd, to);
        if (segEnd - segStart <= 0.001) continue;
        const buffer = this.buffers.get(clip.audioId);
        if (!buffer) continue;
        const offset = clip.sourceStart + (segStart - clipStart);
        if (offset < 0 || offset >= buffer.duration - 0.001) continue;
        const duration = Math.min(segEnd - segStart, buffer.duration - offset);
        if (duration <= 0.001) continue;
        const node = ctx.createBufferSource();
        node.buffer = buffer;
        node.connect(chain.input);
        const when = baseCtxTime + (segStart - from);
        try {
          node.start(when, offset, duration);
        } catch {
          try {
            node.disconnect();
          } catch {
            // Ignore.
          }
          continue;
        }
        this.sources.add(node);
        node.onended = () => {
          this.sources.delete(node);
          try {
            node.disconnect();
          } catch {
            // Ignore.
          }
        };
      }
    }
  }

  private scheduleLoopAhead(): void {
    if (!this.ctx || this.state !== 'playing' || !this.loop.enabled) return;
    const len = this.loop.end - this.loop.start;
    if (len <= 0.02) return;
    const horizon = this.ctx.currentTime + 1.5;
    let guard = 0;
    while (this.loopScheduledUntil < horizon && guard < 64) {
      this.scheduleClips(this.loop.start, this.loop.end, this.loopScheduledUntil);
      this.loopScheduledUntil += len;
      guard++;
    }
  }

  /** Called on every animation frame while the studio is open. */
  tick(): void {
    if (this.state === 'playing' && this.loop.enabled) this.scheduleLoopAhead();
  }

  private startPlaybackFrom(pos: number, resetSession: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.clearEndTimer();
    this.stopSourcesOnly();
    const timelineEnd = this.getTimelineEnd();
    let p = Math.max(0, pos);
    if (this.loop.enabled) {
      if (p < this.loop.start - 0.001 || p >= this.loop.end - 0.001) p = this.loop.start;
    } else if (timelineEnd > 0 && p >= timelineEnd - 0.02) {
      // Playback was started at the end of the song: start over.
      p = 0;
    }
    if (resetSession) this.playSessionStart = p;
    const startAt = ctx.currentTime + 0.045;
    this.startPos = p;
    this.startCtxTime = startAt;
    this.scheduleClips(p, this.loop.enabled ? this.loop.end : Infinity, startAt);
    const myToken = this.playToken;
    if (this.loop.enabled) {
      const len = this.loop.end - this.loop.start;
      this.loopBoundaryCtx = startAt + Math.max(0, this.loop.end - p);
      this.loopScheduledUntil = this.loopBoundaryCtx;
      this.scheduleLoopAhead();
      void len;
    } else {
      const remaining = Math.max(0, timelineEnd - p);
      const ms = Math.max(0, (startAt - ctx.currentTime + remaining) * 1000 + 40);
      this.endTimer = window.setTimeout(() => {
        if (myToken !== this.playToken || this.state !== 'playing') return;
        this.finishPlayback();
      }, ms);
    }
    this.state = 'playing';
    this.pausedMode = null;
    this.notify();
    void myToken;
  }

  private finishPlayback(): void {
    this.clearEndTimer();
    this.stopSourcesOnly();
    this.state = 'stopped';
    this.pausedMode = null;
    this.playhead = 0;
    this.auditionTrackId = null;
    this.applyMix();
    this.notify();
  }

  // ------------------------------------------------------------- transport

  async play(from?: number): Promise<void> {
    if (this.state === 'starting' || this.state === 'recording' || this.state === 'finalizing') return;
    if (this.state === 'paused' && this.pausedMode === 'recording') return;
    const ctx = await this.resumeContext();
    this.syncGraph();
    const timelineEnd = this.getTimelineEnd();
    if (timelineEnd <= 0.01) {
      this.callbacks.onError('Nothing to play yet. Arm a track and press the record button to record your first take.');
      return;
    }
    this.auditionTrackId = null;
    this.applyMix();
    let pos = from ?? this.playhead;
    if (pos >= timelineEnd - 0.02) pos = 0;
    pos = Math.max(0, pos);
    void ctx;
    this.startPlaybackFrom(pos, true);
  }

  async pause(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.state === 'playing') {
      const pos = this.getPosition();
      this.clearEndTimer();
      this.stopSourcesOnly();
      this.playhead = pos;
      this.state = 'paused';
      this.pausedMode = 'playback';
      this.notify();
      return;
    }
    if (this.state === 'recording') {
      const pos = this.getPosition();
      this.stopSourcesOnly();
      this.playhead = pos;
      try {
        this.capture?.pause();
      } catch {
        // The microphone may already be gone; the interruption handler will finalize.
      }
      this.state = 'paused';
      this.pausedMode = 'recording';
      this.notify();
    }
  }

  async resume(): Promise<void> {
    if (this.state === 'paused' && this.pausedMode === 'playback') {
      const ctx = await this.resumeContext();
      this.syncGraph();
      this.startPlaybackFrom(this.playhead, false);
      void ctx;
      return;
    }
    if (this.state === 'paused' && this.pausedMode === 'recording') {
      const cap = this.capture;
      if (!cap) {
        await this.finalizeRecording('interrupt', 'The microphone is no longer available. Your take was saved.');
        return;
      }
      try {
        const ctx = await this.resumeContext();
        this.syncGraph();
        const startAt = ctx.currentTime + 0.05;
        cap.startAt(Math.ceil(startAt * ctx.sampleRate));
        this.startPos = this.playhead;
        this.startCtxTime = startAt;
        this.scheduleClips(this.playhead, Infinity, startAt);
        this.state = 'recording';
        this.pausedMode = null;
        this.notify();
      } catch {
        await this.finalizeRecording('interrupt', 'Recording could not continue. Your take was saved.');
      }
    }
  }

  stop(): void {
    if (this.state === 'starting') {
      this.opToken++;
      this.state = 'stopped';
      this.pausedMode = null;
      this.notify();
      return;
    }
    if (this.state === 'recording' || (this.state === 'paused' && this.pausedMode === 'recording')) {
      void this.finalizeRecording('stop');
      return;
    }
    if (this.state === 'playing' || (this.state === 'paused' && this.pausedMode === 'playback')) {
      this.clearEndTimer();
      this.stopSourcesOnly();
      this.auditionTrackId = null;
      this.applyMix();
      this.state = 'stopped';
      this.pausedMode = null;
      this.playhead = this.playSessionStart;
      this.notify();
    }
  }

  seek(pos: number): void {
    if (!this.ctx) {
      this.playhead = Math.max(0, pos);
      this.notify();
      return;
    }
    if (this.state === 'starting' || this.state === 'recording' || this.state === 'paused' || this.state === 'finalizing') {
      return;
    }
    const p = Math.max(0, pos);
    const timelineEnd = this.getTimelineEnd();
    if (this.loop.enabled && (p < this.loop.start - 0.001 || p > this.loop.end + 0.001)) {
      this.loop.enabled = false;
      this.callbacks.onLoopDisabled();
    }
    if (this.state === 'playing') {
      if (timelineEnd > 0 && p >= timelineEnd - 0.02) {
        this.clearEndTimer();
        this.stopSourcesOnly();
        this.state = 'stopped';
        this.playhead = p;
        this.notify();
        return;
      }
      this.startPlaybackFrom(p, false);
      return;
    }
    this.playhead = p;
    this.notify();
  }

  rewind(): void {
    if (this.state === 'recording' || this.state === 'starting' || this.state === 'finalizing') return;
    if (this.state === 'paused') return;
    const cur = this.state === 'playing' ? this.getPosition() : this.playhead;
    this.seek(Math.max(0, cur - 5));
  }

  forward(): void {
    if (this.state === 'recording' || this.state === 'starting' || this.state === 'finalizing') return;
    if (this.state === 'paused') return;
    const cur = this.state === 'playing' ? this.getPosition() : this.playhead;
    const end = this.getTimelineEnd();
    const target = cur + 5;
    this.seek(end > 0 ? Math.min(end, target) : target);
  }

  // ------------------------------------------------------------------ loop

  setLoop(enabled: boolean, start = 0, end = 0, clipId: string | null = null): void {
    const valid = enabled && end - start >= 0.1;
    this.loop = valid
      ? { enabled: true, start: Math.max(0, start), end, clipId }
      : { enabled: false, start: 0, end: 0, clipId: null };
    if (this.ctx && this.state === 'playing') {
      const cur = this.getPosition();
      this.startPlaybackFrom(cur, false);
      return;
    }
    if (this.state === 'paused' && this.pausedMode === 'playback' && this.loop.enabled) {
      if (this.playhead < this.loop.start || this.playhead >= this.loop.end) this.playhead = this.loop.start;
    }
    this.notify();
  }

  disableLoop(): void {
    if (!this.loop.enabled) return;
    this.setLoop(false);
  }

  // -------------------------------------------------------------- audition

  async findAudition(trackId: string): Promise<boolean> {
    return this.tracks.some((t) => t.id === trackId && t.clips.length > 0);
  }

  async audition(trackId: string): Promise<void> {
    if (this.state === 'starting' || this.state === 'recording' || this.state === 'finalizing') return;
    if (this.state === 'paused' && this.pausedMode === 'recording') return;
    const track = this.tracks.find((t) => t.id === trackId);
    if (!track || track.clips.length === 0) {
      this.callbacks.onError('This track has no recordings to play yet.');
      return;
    }
    if (this.auditionTrackId === trackId) {
      if (this.state === 'playing' || this.state === 'paused') {
        this.clearEndTimer();
        this.stopSourcesOnly();
        this.playhead = this.state === 'paused' ? this.playSessionStart : this.playSessionStart;
        this.state = 'stopped';
        this.pausedMode = null;
      }
      this.auditionTrackId = null;
      this.applyMix();
      this.notify();
      return;
    }
    this.auditionTrackId = trackId;
    this.applyMix();
    if (this.state === 'playing' || this.state === 'paused') {
      this.notify();
      return;
    }
    await this.resumeContext();
    this.syncGraph();
    const end = this.getTimelineEnd();
    let pos = this.playhead;
    if (end > 0 && pos >= end - 0.02) pos = 0;
    this.startPlaybackFrom(Math.max(0, pos), true);
  }

  // ------------------------------------------------------------- recording

  private async requestMic(): Promise<MediaStream> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(MIC_GUIDANCE);
    }
    if (window.isSecureContext === false) {
      throw new Error(MIC_GUIDANCE);
    }
    return navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 1 },
      },
      video: false,
    });
  }

  private describeMicError(err: unknown): string {
    const e = err as { name?: string; message?: string } | null;
    const name = e?.name ?? '';
    const msg = e?.message ?? '';
    switch (name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
      case 'SecurityError':
        return 'Microphone permission was blocked. Tap the lock icon in the address bar, allow Microphone for this site, then press Record again.';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return 'No microphone was found. Connect a microphone (or a headset with a mic) and try again.';
      case 'NotReadableError':
      case 'TrackStartError':
        return 'The microphone is busy or unavailable. Close other apps that may be using it, then try again.';
      case 'OverconstrainedError':
      case 'ConstraintNotSatisfiedError':
        return 'This microphone could not be opened with the needed settings. Try another microphone.';
      case 'AbortError':
        return 'Microphone access was interrupted. Press Record to try again.';
      default:
        if (/browser cannot record|Web Audio|https:\/\//i.test(msg)) return msg;
        return `Could not start recording: ${msg || 'the microphone could not be opened.'}`;
    }
  }

  private handleMicEnded = (): void => {
    if (this.state === 'recording' || (this.state === 'paused' && this.pausedMode === 'recording')) {
      void this.finalizeRecording('interrupt', 'The microphone disconnected. Your take was saved.');
    }
  };

  private async createCapture(stream: MediaStream, token: number): Promise<CaptureSession> {
    const ctx = this.ctx;
    if (!ctx) throw new Error('Audio is not ready.');
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      throw new Error('This browser cannot record with tight timing. Open Mogar Studio in a current version of Chrome, Edge, Firefox or Safari.');
    }
    if (!this.workletLoaded) {
      await ctx.audioWorklet.addModule(workletUrl);
      this.workletLoaded = true;
    }
    if (token !== this.opToken) throw new Error('cancelled');
    const micTrack = stream.getAudioTracks()[0];
    if (!micTrack) throw new Error('No microphone track was found.');
    const settings = micTrack.getSettings ? micTrack.getSettings() : ({} as MediaTrackSettings);
    const rawChannels = Number(settings.channelCount ?? 1);
    const channels = rawChannels >= 2 ? 2 : 1;

    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'pcm-recorder', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: channels,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: { channels },
    });
    const sink = ctx.createGain();
    sink.gain.value = 0;
    node.connect(sink);
    sink.connect(ctx.destination);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.45;
    source.connect(analyser);
    source.connect(node);

    const cap = new CaptureSession(channels, ctx.sampleRate, node);
    cap.source = source;
    cap.sink = sink;
    cap.analyser = analyser;
    cap.micTrack = micTrack;
    micTrack.addEventListener('ended', this.handleMicEnded);
    this.levelBuffer = new Float32Array(analyser.fftSize);
    this.micAnalyser = analyser;
    return cap;
  }

  private releaseCaptureResources(cap: CaptureSession | null, stream: MediaStream | null): void {
    if (cap) {
      try {
        cap.micTrack?.removeEventListener('ended', this.handleMicEnded);
      } catch {
        // Ignore.
      }
      try {
        cap.source?.disconnect();
      } catch {
        // Ignore.
      }
      try {
        if (cap.analyser) cap.source?.disconnect(cap.analyser);
      } catch {
        // Ignore.
      }
      try {
        cap.node.disconnect();
      } catch {
        // Ignore.
      }
      try {
        cap.sink?.disconnect();
      } catch {
        // Ignore.
      }
    }
    if (stream) {
      for (const t of stream.getTracks()) {
        try {
          t.stop();
        } catch {
          // Ignore.
        }
      }
    }
    this.micAnalyser = null;
    this.levelBuffer = null;
  }

  async startRecording(trackId: string): Promise<void> {
    if (
      this.state === 'starting' ||
      this.state === 'recording' ||
      this.state === 'finalizing' ||
      (this.state === 'paused' && this.pausedMode === 'recording')
    ) {
      return;
    }
    const ctx = this.getContext();
    const token = ++this.opToken;
    const fromPos = this.state === 'playing' ? this.getPosition() : this.playhead;
    this.clearEndTimer();
    this.stopSourcesOnly();
    this.playhead = Math.max(0, fromPos);
    this.loop = { enabled: false, start: 0, end: 0, clipId: null };
    this.callbacks.onLoopDisabled();
    this.auditionTrackId = null;
    this.applyMix();
    this.state = 'starting';
    this.pausedMode = null;
    this.notify();

    let stream: MediaStream | null = null;
    let cap: CaptureSession | null = null;
    try {
      await this.resumeContext();
      this.syncGraph();
      stream = await this.requestMic();
      if (token !== this.opToken || this.state !== 'starting') {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      cap = await this.createCapture(stream, token);
      if (token !== this.opToken || this.state !== 'starting') {
        this.releaseCaptureResources(cap, stream);
        return;
      }
      const startAt = ctx.currentTime + 0.075;
      this.capture = cap;
      this.micStream = stream;
      this.recordTrackId = trackId;
      this.recordStartPos = fromPos;
      this.startPos = fromPos;
      this.startCtxTime = startAt;
      cap.startAt(Math.ceil(startAt * ctx.sampleRate));
      this.scheduleClips(fromPos, Infinity, startAt);
      this.state = 'recording';
      this.pausedMode = null;
      this.notify();
    } catch (err) {
      this.releaseCaptureResources(cap, stream);
      this.capture = null;
      this.micStream = null;
      if (token === this.opToken && this.state === 'starting') {
        this.state = 'stopped';
        this.pausedMode = null;
        this.playhead = fromPos;
        this.notify();
        const message = err instanceof Error && err.message === 'cancelled' ? '' : this.describeMicError(err);
        if (message) this.callbacks.onError(message);
      }
    }
  }

  /** Stops a live recording because the app went to the background or the mic was lost. */
  async interruptRecording(note?: string): Promise<void> {
    if (this.state === 'starting') {
      this.stop();
      return;
    }
    if (this.state === 'recording' || (this.state === 'paused' && this.pausedMode === 'recording')) {
      await this.finalizeRecording('interrupt', note);
    }
  }

  private async finalizeRecording(reason: 'stop' | 'interrupt', note?: string): Promise<void> {
    if (this.finalizing) return;
    const cap = this.capture;
    if (!cap) {
      this.state = 'stopped';
      this.pausedMode = null;
      this.notify();
      return;
    }
    this.finalizing = true;
    const stream = this.micStream;
    const trackId = this.recordTrackId;
    const start = this.recordStartPos;
    const endAtStop = this.state === 'recording' ? this.getPosition() : this.playhead;
    this.state = 'finalizing';
    this.pausedMode = null;
    this.clearEndTimer();
    this.stopSourcesOnly();
    this.capture = null;
    this.micStream = null;
    this.auditionTrackId = null;
    this.applyMix();
    this.notify();

    let channels: Float32Array[] = [];
    try {
      channels = await cap.stop();
    } catch {
      channels = [];
    }
    this.releaseCaptureResources(cap, stream);
    void endAtStop;
    const duration = channels.length > 0 ? channels[0].length / cap.sampleRate : 0;

    if (!trackId || channels.length === 0 || duration < 0.08) {
      this.playhead = start;
      this.state = 'stopped';
      this.finalizing = false;
      this.callbacks.onTakeDiscarded('The recording was too short to save. Press record, make sound, then press stop.');
      this.notify();
      return;
    }

    const endAt = start + duration;
    this.playhead = endAt;
    try {
      await this.callbacks.onTakeReady({
        trackId,
        channels,
        sampleRate: cap.sampleRate,
        duration,
        start,
        interrupted: reason === 'interrupt',
        note,
      });
    } catch (err) {
      console.error('Take save failed', err);
      this.callbacks.onError(err instanceof Error ? err.message : 'The recording could not be saved.');
    }
    this.finalizing = false;
    this.state = 'stopped';
    this.pausedMode = null;
    this.notify();
  }

  /** Stop any playback before a structural edit. Does nothing while recording. */
  stopPlaybackIfNeeded(): void {
    if (this.state === 'playing' || (this.state === 'paused' && this.pausedMode === 'playback')) {
      this.clearEndTimer();
      this.stopSourcesOnly();
      this.auditionTrackId = null;
      this.applyMix();
      this.state = 'stopped';
      this.pausedMode = null;
      this.notify();
    }
  }

  isBusyRecording(): boolean {
    return this.state === 'starting' || this.state === 'recording' || this.state === 'finalizing' || (this.state === 'paused' && this.pausedMode === 'recording');
  }
}
