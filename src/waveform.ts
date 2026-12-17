import { PEAKS_PER_SEC, formatTime } from './types';

export interface ScaleSteps {
  rulerStep: number;
  minorDivisions: number;
  gridStep: number;
}

const RULER_STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
const GRID_STEPS = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];

export function getScaleSteps(pxPerSec: number): ScaleSteps {
  let rulerStep = RULER_STEPS[RULER_STEPS.length - 1];
  for (const step of RULER_STEPS) {
    if (step * pxPerSec >= 58) {
      rulerStep = step;
      break;
    }
  }
  let gridStep = GRID_STEPS[GRID_STEPS.length - 1];
  for (const step of GRID_STEPS) {
    if (step * pxPerSec >= 24) {
      gridStep = step;
      break;
    }
  }
  let minorDivisions = 5;
  if (rulerStep === 0.1) minorDivisions = 5;
  else if (rulerStep === 0.25) minorDivisions = 5;
  else if (rulerStep === 0.5) minorDivisions = 5;
  else if (rulerStep === 1) minorDivisions = 4;
  else if (rulerStep === 2) minorDivisions = 4;
  else if (rulerStep === 5) minorDivisions = 5;
  else if (rulerStep === 10) minorDivisions = 5;
  else if (rulerStep === 15) minorDivisions = 3;
  else if (rulerStep === 30) minorDivisions = 3;
  else if (rulerStep === 60) minorDivisions = 4;
  else minorDivisions = 5;
  return { rulerStep, minorDivisions, gridStep };
}

function labelFor(time: number, step: number): string {
  if (step < 1) return formatTime(time, true);
  return formatTime(time, false);
}

/** Builds tick elements for the time ruler. */
export function buildRulerTicks(durationSeconds: number, pxPerSec: number): string {
  const { rulerStep, minorDivisions } = getScaleSteps(pxPerSec);
  const majorCount = Math.floor(durationSeconds / rulerStep) + 1;
  const includeMinor = majorCount * minorDivisions <= 2600;
  const parts: string[] = [];
  const totalSteps = Math.floor(durationSeconds / rulerStep);
  for (let i = 0; i <= totalSteps; i++) {
    const t = i * rulerStep;
    const left = t * pxPerSec;
    parts.push(
      `<div class="r-tick major" style="left:${left}px"><span class="r-label">${labelFor(t, rulerStep)}</span></div>`,
    );
    if (includeMinor && i < totalSteps) {
      for (let j = 1; j < minorDivisions; j++) {
        const mt = t + (rulerStep * j) / minorDivisions;
        parts.push(`<div class="r-tick minor" style="left:${mt * pxPerSec}px"></div>`);
      }
    }
  }
  // A final minor tick before the end keeps the ruler visually complete.
  parts.push(`<div class="r-tick major end" style="left:${durationSeconds * pxPerSec}px"></div>`);
  return parts.join('');
}

export interface WaveOptions {
  peaks: number[];
  sourceStart: number;
  sourceEnd: number;
  cssWidth: number;
  cssHeight: number;
  color?: string;
  dim?: boolean;
}

/**
 * Draws a waveform for a source range into a canvas.
 * Works in device pixels and caps the backing size for mobile performance.
 */
export function drawClipWaveform(canvas: HTMLCanvasElement, opts: WaveOptions): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cssW = Math.max(8, opts.cssWidth);
  const cssH = Math.max(16, opts.cssHeight);
  const bw = Math.max(1, Math.min(4096, Math.round(cssW * dpr)));
  const bh = Math.max(1, Math.min(512, Math.round(cssH * dpr)));
  if (canvas.width !== bw) canvas.width = bw;
  if (canvas.height !== bh) canvas.height = bh;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, bw, bh);

  const scaleY = bh / cssH;
  const topPad = 17 * scaleY;
  const bottomPad = 5 * scaleY;
  const usable = Math.max(4, bh - topPad - bottomPad);
  const centerY = topPad + usable / 2;
  const amp = (usable / 2) * 0.96;

  const peaks = opts.peaks;
  const span = Math.max(0.001, opts.sourceEnd - opts.sourceStart);
  ctx.fillStyle = opts.color ?? (opts.dim ? 'rgba(87,255,198,0.45)' : 'rgba(87,255,198,0.95)');

  const barW = Math.max(2, Math.round(2 * dpr));
  const gap = Math.max(1, Math.round(1 * dpr));
  const step = barW + gap;
  const count = Math.max(1, Math.floor(bw / step));
  const cols = peaks.length;
  const totalPeakDuration = cols / PEAKS_PER_SEC;

  for (let i = 0; i < count; i++) {
    const x = i * step;
    const frac = (x + barW / 2) / bw;
    const t = opts.sourceStart + frac * span;
    let peak = 0;
    if (cols > 0 && totalPeakDuration > 0) {
      const bucketPerSec = cols / totalPeakDuration;
      const t2 = opts.sourceStart + ((x + barW) / bw) * span;
      let i0 = Math.floor(t * bucketPerSec);
      let i1 = Math.floor(t2 * bucketPerSec);
      if (i1 <= i0) i1 = i0 + 1;
      i0 = Math.max(0, Math.min(cols - 1, i0));
      i1 = Math.max(i0 + 1, Math.min(cols, i1));
      for (let k = i0; k < i1; k++) {
        const p = peaks[k];
        if (p > peak) peak = p;
      }
    }
    const val = Math.max(0.018, Math.min(1, peak));
    const half = Math.max(1, val * amp);
    ctx.fillRect(x, centerY - half, barW, half * 2);
  }

  // Soft baseline so silent recordings still read as audio clips.
  if (cols === 0 || opts.peaks.length === 0) {
    ctx.fillStyle = 'rgba(87,255,198,0.32)';
    ctx.fillRect(0, Math.round(centerY), bw, Math.max(1, Math.round(scaleY)));
  }
}
