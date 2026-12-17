import { formatDb, formatPan, type Track } from './types';

export type ParamKey =
  | 'volume'
  | 'pan'
  | 'gain'
  | 'eqLow'
  | 'eqMid'
  | 'eqHigh'
  | 'reverb'
  | 'delay'
  | 'distortion';

export interface ParamConfig {
  label: string;
  title: string;
  min: number;
  max: number;
  step: number;
  scaled: boolean;
}

export const PARAMS: Record<ParamKey, ParamConfig> = {
  volume: { label: 'Volume', title: 'Volume (fader)', min: -36, max: 6, step: 0.5, scaled: false },
  pan: { label: 'Pan', title: 'Pan left / right', min: -100, max: 100, step: 1, scaled: true },
  gain: { label: 'Gain', title: 'Input gain', min: -12, max: 12, step: 0.5, scaled: false },
  eqLow: { label: 'EQ Low', title: 'Low shelf, 180 Hz', min: -12, max: 12, step: 0.5, scaled: false },
  eqMid: { label: 'EQ Mid', title: 'Mid bell, 1 kHz', min: -12, max: 12, step: 0.5, scaled: false },
  eqHigh: { label: 'EQ High', title: 'High shelf, 4.5 kHz', min: -12, max: 12, step: 0.5, scaled: false },
  reverb: { label: 'Reverb', title: 'Reverb mix', min: 0, max: 100, step: 1, scaled: true },
  delay: { label: 'Delay', title: 'Delay mix (0.3 s echo)', min: 0, max: 100, step: 1, scaled: true },
  distortion: { label: 'Distortion', title: 'Distortion drive', min: 0, max: 100, step: 1, scaled: true },
};

export const MIX_ORDER: ParamKey[] = ['pan', 'gain', 'reverb', 'delay', 'distortion', 'eqLow', 'eqMid', 'eqHigh'];

export function esc(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function snap(value: number, step: number): number {
  return Math.round(value / step) * step;
}

export function setHTMLIfChanged(el: HTMLElement, html: string): void {
  if (el.dataset.htmlCache === html) return;
  el.dataset.htmlCache = html;
  el.innerHTML = html;
}

export function setTextIfChanged(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export function inputValueFor(key: ParamKey, value: number): number {
  return PARAMS[key].scaled ? value * 100 : value;
}

export function storeValueFor(key: ParamKey, raw: number): number {
  const cfg = PARAMS[key];
  const v = clamp(raw, cfg.min, cfg.max);
  return cfg.scaled ? v / 100 : v;
}

export function paramDisplay(key: ParamKey, value: number): string {
  if (key === 'pan') return formatPan(value);
  if (key === 'reverb' || key === 'delay' || key === 'distortion') return `${Math.round(value * 100)}%`;
  return formatDb(value);
}

export function renderParamControl(track: Track, key: ParamKey, extraClass = ''): string {
  const cfg = PARAMS[key];
  const value = track[key];
  const inputValue = inputValueFor(key, value);
  const pct = clamp(((inputValue - cfg.min) / (cfg.max - cfg.min)) * 100, 0, 100);
  return `
    <label class="param param-${key} ${extraClass}" title="${cfg.title}">
      <span class="param-top">
        <span class="param-name">${cfg.label}</span>
        <output class="param-val" data-output="${key}">${paramDisplay(key, value)}</output>
      </span>
      <input type="range" class="param-range" data-param="${key}" min="${cfg.min}" max="${cfg.max}" step="${cfg.step}" value="${inputValue}" style="--fill:${pct.toFixed(1)}%" aria-label="${esc(track.name)} ${cfg.label}">
    </label>`;
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function hasAnyFx(track: Track): boolean {
  return (
    Math.abs(track.pan) > 0.001 ||
    Math.abs(track.gain) > 0.001 ||
    Math.abs(track.eqLow) > 0.001 ||
    Math.abs(track.eqMid) > 0.001 ||
    Math.abs(track.eqHigh) > 0.001 ||
    track.reverb > 0.001 ||
    track.delay > 0.001 ||
    track.distortion > 0.001
  );
}

export function formatDate(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}
