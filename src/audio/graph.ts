import type { Track } from '../types';
import { dbToGain } from './wav';

export const MASTER_GAIN = 0.85;
export const DELAY_SECONDS = 0.3;

export interface TrackChain {
  input: GainNode;
  inputGain: GainNode;
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  distDrive: GainNode;
  shaper: WaveShaperNode;
  distComp: GainNode;
  pan: StereoPannerNode;
  convolver: ConvolverNode;
  reverbWet: GainNode;
  delay: DelayNode;
  delayFeedback: GainNode;
  delayWet: GainNode;
  volume: GainNode;
  gate: GainNode;
  reverbOn: boolean;
  delayOn: boolean;
  distortionAmount: number;
  trackId: string;
}

const impulseCache = new WeakMap<BaseAudioContext, AudioBuffer>();
const curveCache = new Map<number, Float32Array<ArrayBuffer>>();

function makeImpulse(ctx: BaseAudioContext): AudioBuffer {
  const cached = impulseCache.get(ctx);
  if (cached) return cached;
  const seconds = 2.2;
  const rate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(rate * seconds));
  const impulse = ctx.createBuffer(2, length, rate);
  // Deterministic noise so live playback and export sound the same.
  let seed = 0x9e3779b9;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) / 0xffffffff) * 2 - 1;
  };
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let smooth = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const decay = Math.pow(1 - t, 2.6);
      const noise = rand();
      smooth = smooth * 0.55 + noise * 0.45;
      // Short pre-delay so the dry signal stays clear.
      const pre = i < rate * 0.012 ? 0 : 1;
      data[i] = smooth * decay * pre * 0.6;
    }
  }
  impulseCache.set(ctx, impulse);
  return impulse;
}

function makeDriveCurve(amount: number): Float32Array<ArrayBuffer> {
  const key = Math.round(amount * 200);
  const cached = curveCache.get(key);
  if (cached) return cached;
  const n = 2048;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  if (key <= 0) {
    for (let i = 0; i < n; i++) curve[i] = (i / (n - 1)) * 2 - 1;
  } else {
    const norm = Math.tanh(3);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(3 * x) / norm;
    }
  }
  curveCache.set(key, curve);
  return curve;
}

export function createTrackChain(ctx: BaseAudioContext, track: Track, destination: AudioNode): TrackChain {
  const input = ctx.createGain();
  input.gain.value = 1;

  const inputGain = ctx.createGain();
  inputGain.gain.value = dbToGain(track.gain);

  const eqLow = ctx.createBiquadFilter();
  eqLow.type = 'lowshelf';
  eqLow.frequency.value = 180;
  eqLow.gain.value = track.eqLow;

  const eqMid = ctx.createBiquadFilter();
  eqMid.type = 'peaking';
  eqMid.frequency.value = 1000;
  eqMid.Q.value = 0.9;
  eqMid.gain.value = track.eqMid;

  const eqHigh = ctx.createBiquadFilter();
  eqHigh.type = 'highshelf';
  eqHigh.frequency.value = 4500;
  eqHigh.gain.value = track.eqHigh;

  const distDrive = ctx.createGain();
  const shaper = ctx.createWaveShaper();
  shaper.oversample = '4x';
  const distComp = ctx.createGain();
  distDrive.gain.value = 1;
  shaper.curve = makeDriveCurve(0);
  distComp.gain.value = 1;

  const pan = ctx.createStereoPanner();
  pan.pan.value = Math.max(-1, Math.min(1, track.pan));

  const convolver = ctx.createConvolver();
  convolver.normalize = false;
  convolver.buffer = makeImpulse(ctx);
  const reverbWet = ctx.createGain();
  reverbWet.gain.value = 0;

  const delay = ctx.createDelay(1.5);
  delay.delayTime.value = DELAY_SECONDS;
  const delayFeedback = ctx.createGain();
  delayFeedback.gain.value = 0.3;
  const delayWet = ctx.createGain();
  delayWet.gain.value = 0;
  delay.connect(delayFeedback);
  delayFeedback.connect(delay);
  delay.connect(delayWet);

  const volume = ctx.createGain();
  volume.gain.value = dbToGain(track.volume);
  const gate = ctx.createGain();
  gate.gain.value = track.mute ? 0 : 1;

  // Main signal path.
  input.connect(inputGain);
  inputGain.connect(eqLow);
  eqLow.connect(eqMid);
  eqMid.connect(eqHigh);
  eqHigh.connect(distDrive);
  distDrive.connect(shaper);
  shaper.connect(distComp);
  distComp.connect(pan);
  // Dry signal always reaches the fader.
  pan.connect(volume);
  // Effect returns feed the same fader.
  reverbWet.connect(volume);
  delayWet.connect(volume);
  volume.connect(gate);
  gate.connect(destination);

  const chain: TrackChain = {
    input,
    inputGain,
    eqLow,
    eqMid,
    eqHigh,
    distDrive,
    shaper,
    distComp,
    pan,
    convolver,
    reverbWet,
    delay,
    delayFeedback,
    delayWet,
    volume,
    gate,
    reverbOn: false,
    delayOn: false,
    distortionAmount: 0,
    trackId: track.id,
  };
  updateChain(ctx, chain, track, false);
  return chain;
}

function setParam(param: AudioParam, value: number, ctx: BaseAudioContext, smooth: boolean) {
  if (!Number.isFinite(value)) return;
  if (smooth) {
    const now = ctx.currentTime;
    try {
      param.cancelScheduledValues(now);
      param.setTargetAtTime(value, now, 0.015);
    } catch {
      param.value = value;
    }
  } else {
    param.value = value;
  }
}

/** Updates a live chain without rebuilding it. Optionally schedules smooth changes. */
export function updateChain(ctx: BaseAudioContext, chain: TrackChain, track: Track, smooth = true): void {
  setParam(chain.inputGain.gain, dbToGain(track.gain), ctx, smooth);
  setParam(chain.eqLow.gain, track.eqLow, ctx, smooth);
  setParam(chain.eqMid.gain, track.eqMid, ctx, smooth);
  setParam(chain.eqHigh.gain, track.eqHigh, ctx, smooth);
  setParam(chain.pan.pan, Math.max(-1, Math.min(1, track.pan)), ctx, smooth);

  const dist = Math.max(0, Math.min(1, track.distortion));
  const distKey = Math.round(dist * 200);
  if (distKey !== Math.round(chain.distortionAmount * 200)) {
    chain.shaper.curve = makeDriveCurve(dist);
    chain.distortionAmount = dist;
  }
  setParam(chain.distDrive.gain, dist > 0.004 ? 1 + dist * 24 : 1, ctx, smooth);
  setParam(chain.distComp.gain, dist > 0.004 ? 1 / (1 + dist * 2.5) : 1, ctx, smooth);

  const reverb = Math.max(0, Math.min(1, track.reverb));
  const reverbOn = reverb > 0.004;
  if (reverbOn !== chain.reverbOn) {
    try {
      if (reverbOn) chain.pan.connect(chain.convolver);
      else chain.pan.disconnect(chain.convolver);
    } catch {
      // Connection was already in the wanted state.
    }
    chain.reverbOn = reverbOn;
  }
  setParam(chain.reverbWet.gain, reverbOn ? reverb * 0.7 : 0, ctx, smooth);

  const delayMix = Math.max(0, Math.min(1, track.delay));
  const delayOn = delayMix > 0.004;
  if (delayOn !== chain.delayOn) {
    try {
      if (delayOn) chain.pan.connect(chain.delay);
      else chain.pan.disconnect(chain.delay);
    } catch {
      // Connection was already in the wanted state.
    }
    chain.delayOn = delayOn;
  }
  setParam(chain.delayWet.gain, delayOn ? delayMix * 0.55 : 0, ctx, smooth);
  setParam(chain.delayFeedback.gain, 0.22 + delayMix * 0.25, ctx, smooth);

  setParam(chain.volume.gain, dbToGain(track.volume), ctx, smooth);
  const audible = !track.mute;
  if (smooth) setParam(chain.gate.gain, audible ? 1 : 0, ctx, true);
  else chain.gate.gain.value = audible ? 1 : 0;
}

export function disposeChain(chain: TrackChain): void {
  const nodes: AudioNode[] = [
    chain.input,
    chain.inputGain,
    chain.eqLow,
    chain.eqMid,
    chain.eqHigh,
    chain.distDrive,
    chain.shaper,
    chain.distComp,
    chain.pan,
    chain.convolver,
    chain.reverbWet,
    chain.delay,
    chain.delayFeedback,
    chain.delayWet,
    chain.volume,
    chain.gate,
  ];
  for (const node of nodes) {
    try {
      node.disconnect();
    } catch {
      // Already disconnected.
    }
  }
}
