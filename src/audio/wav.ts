import { PEAKS_PER_SEC } from '../types';

/** Encodes raw float channels as a 16-bit PCM WAV file. */
export function encodeWav(channels: Float32Array[], sampleRate: number): Blob {
  const numChannels = channels.length;
  const length = channels[0]?.length ?? 0;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      let s = channels[ch][i];
      s = Math.max(-1, Math.min(1, s));
      view.setInt16(offset, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/** Computes waveform peaks (max absolute value) for a set of float channels. */
export function computePeaks(channels: Float32Array[], sampleRate: number): number[] {
  const length = channels[0]?.length ?? 0;
  const duration = length / sampleRate;
  const buckets = Math.max(1, Math.ceil(duration * PEAKS_PER_SEC));
  const peaks = new Array<number>(buckets).fill(0);
  if (length === 0) return peaks;
  const samplesPerBucket = sampleRate / PEAKS_PER_SEC;
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor(b * samplesPerBucket);
    const end = Math.min(length, Math.max(start + 1, Math.floor((b + 1) * samplesPerBucket)));
    let max = 0;
    for (let ch = 0; ch < channels.length; ch++) {
      const data = channels[ch];
      for (let i = start; i < end; i++) {
        const v = data[i] < 0 ? -data[i] : data[i];
        if (v > max) max = v;
      }
    }
    peaks[b] = Math.round(Math.min(1, max) * 1000) / 1000;
  }
  return peaks;
}

export function computePeaksFromBuffer(buffer: AudioBuffer): number[] {
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) channels.push(buffer.getChannelData(ch));
  return computePeaks(channels, buffer.sampleRate);
}

export function concatFloat32(chunks: Float32Array[], totalLength: number): Float32Array {
  const out = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Converts a normalized pixel value to dB for UI gain staging. */
export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function mapPeakRange(peaks: number[], t0: number, t1: number): { start: number; end: number } {
  const len = peaks.length;
  if (len === 0) return { start: 0, end: 0 };
  const total = len / PEAKS_PER_SEC;
  const a = Math.max(0, Math.min(len - 1, Math.floor((t0 / Math.max(total, 1e-6)) * len)));
  const b = Math.max(a + 1, Math.min(len, Math.ceil((t1 / Math.max(total, 1e-6)) * len)));
  return { start: a, end: b };
}
