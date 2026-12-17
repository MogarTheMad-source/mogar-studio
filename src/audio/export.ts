import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { getAudioRecord } from '../db';
import {
  PEAKS_PER_SEC,
  TRACK_TYPES,
  clipDuration,
  clipEnd,
  clone,
  uid,
  type AudioRecord,
  type Clip,
  type Project,
  type Track,
  type TrackType,
} from '../types';
import { DELAY_SECONDS, MASTER_GAIN, createTrackChain, disposeChain } from './graph';
import { computePeaksFromBuffer, encodeWav } from './wav';

export type ExportFormat = 'wav' | 'mp3';

export interface ExportResult {
  blob: Blob;
  fileName: string;
  mime: string;
  duration: number;
  sampleRate: number;
  normalizedDb: number;
  tailSeconds: number;
}

export interface ExportProgress {
  (label: string): void;
}

const EXPORT_SAMPLE_RATE = 44100;
const REVERB_TAIL = 2.2;
const DELAY_TAIL = DELAY_SECONDS * 6;

export function isTrackAudible(track: Track, anySolo: boolean): boolean {
  return !track.mute && (!anySolo || track.solo);
}

export interface ExportPlan {
  audibleTracks: Track[];
  anySolo: boolean;
  end: number;
  tail: number;
  total: number;
  hasClips: boolean;
}

export function getExportPlan(project: Project): ExportPlan {
  const anySolo = project.tracks.some((t) => t.solo);
  const audibleTracks = project.tracks.filter((t) => isTrackAudible(t, anySolo));
  let end = 0;
  let tail = 0;
  for (const track of audibleTracks) {
    for (const clip of track.clips) end = Math.max(end, clipEnd(clip));
    if (track.clips.length > 0) {
      if (track.reverb > 0.004) tail = Math.max(tail, REVERB_TAIL);
      if (track.delay > 0.004) tail = Math.max(tail, DELAY_TAIL);
    }
  }
  return { audibleTracks, anySolo, end, tail, total: end + tail, hasClips: end > 0.01 };
}

/** Renders the real mix offline. Uses the same effect chain as live playback. */
export async function renderProjectMix(
  project: Project,
  buffers: Map<string, AudioBuffer>,
  onProgress?: ExportProgress,
): Promise<{ buffer: AudioBuffer; normalizedDb: number; plan: ExportPlan }> {
  const plan = getExportPlan(project);
  if (!plan.hasClips) {
    throw new Error('There is nothing to export yet. Record a track, and make sure it is not muted.');
  }
  for (const track of plan.audibleTracks) {
    for (const clip of track.clips) {
      if (!buffers.has(clip.audioId)) {
        throw new Error('A recording is missing from device storage. Undo recent edits or restore a backup, then try again.');
      }
    }
  }
  onProgress?.('Rendering mix…');
  const sampleRate = EXPORT_SAMPLE_RATE;
  const length = Math.max(1, Math.ceil(plan.total * sampleRate));
  const OfflineCtor: typeof OfflineAudioContext =
    window.OfflineAudioContext ??
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (!OfflineCtor) throw new Error('This browser cannot render audio files. Use a current browser to export.');

  const offline = new OfflineCtor(2, length, sampleRate);
  const master = offline.createGain();
  master.gain.value = MASTER_GAIN;
  master.connect(offline.destination);

  const chains = [];
  for (const track of plan.audibleTracks) {
    const chain = createTrackChain(offline, track, master);
    chain.gate.gain.value = 1;
    chains.push(chain);
    for (const clip of track.clips) {
      const buffer = buffers.get(clip.audioId);
      if (!buffer) continue;
      const dur = Math.min(clipDuration(clip), buffer.duration - clip.sourceStart);
      if (dur <= 0.001 || clip.start < 0) continue;
      const node = offline.createBufferSource();
      node.buffer = buffer;
      node.connect(chain.input);
      node.start(Math.max(0, clip.start), clip.sourceStart, dur);
    }
  }

  const rendered = await offline.startRendering();
  for (const chain of chains) disposeChain(chain);

  // Prevent hard clipping: reduce the whole mix evenly if peaks pass full scale.
  let peak = 0;
  for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
    const data = rendered.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const v = data[i] < 0 ? -data[i] : data[i];
      if (v > peak) peak = v;
    }
  }
  let normalizedDb = 0;
  if (peak > 0.99) {
    const scale = 0.98 / peak;
    for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
      const data = rendered.getChannelData(ch);
      for (let i = 0; i < data.length; i++) data[i] *= scale;
    }
    normalizedDb = 20 * Math.log10(scale);
  }
  return { buffer: rendered, normalizedDb, plan };
}

async function encodeMp3(buffer: AudioBuffer, bitrate = 192): Promise<Blob> {
  const lame = await import('@breezystack/lamejs');
  const mod = lame as unknown as {
    Mp3Encoder?: new (channels: number, sampleRate: number, kbps: number) => {
      encodeBuffer(left: Int16Array, right?: Int16Array): Uint8Array;
      flush(): Uint8Array;
    };
    default?: {
      Mp3Encoder?: new (channels: number, sampleRate: number, kbps: number) => {
        encodeBuffer(left: Int16Array, right?: Int16Array): Uint8Array;
        flush(): Uint8Array;
      };
    };
  };
  const Encoder = mod.Mp3Encoder ?? mod.default?.Mp3Encoder;
  if (!Encoder) throw new Error('The MP3 encoder could not be loaded. Export WAV instead.');

  const channels = Math.min(2, buffer.numberOfChannels);
  const leftFloat = buffer.getChannelData(0);
  const rightFloat = channels > 1 ? buffer.getChannelData(1) : leftFloat;
  const length = buffer.length;
  const left = new Int16Array(length);
  const right = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    const l = Math.max(-1, Math.min(1, leftFloat[i]));
    const r = Math.max(-1, Math.min(1, rightFloat[i]));
    left[i] = l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff);
    right[i] = r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff);
  }

  const encoder = new Encoder(channels, buffer.sampleRate, bitrate);
  const chunks: Uint8Array[] = [];
  const block = 1152;
  let blocks = 0;
  for (let i = 0; i < length; i += block) {
    const l = left.subarray(i, Math.min(length, i + block));
    const r = right.subarray(i, Math.min(length, i + block));
    const out = channels > 1 ? encoder.encodeBuffer(l, r) : encoder.encodeBuffer(l);
    if (out && out.length > 0) chunks.push(new Uint8Array(out));
    blocks++;
    if (blocks % 80 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  const end = encoder.flush();
  if (end && end.length > 0) chunks.push(new Uint8Array(end));
  return new Blob(chunks as BlobPart[], { type: 'audio/mpeg' });
}

export async function exportSong(
  project: Project,
  buffers: Map<string, AudioBuffer>,
  format: ExportFormat,
  fileNameBase: string,
  onProgress?: ExportProgress,
): Promise<ExportResult> {
  const { buffer, normalizedDb, plan } = await renderProjectMix(project, buffers, onProgress);
  let blob: Blob;
  let mime: string;
  if (format === 'wav') {
    onProgress?.('Writing WAV file…');
    blob = encodeWav(
      Array.from({ length: buffer.numberOfChannels }, (_, ch) => buffer.getChannelData(ch)),
      buffer.sampleRate,
    );
    mime = 'audio/wav';
  } else {
    onProgress?.('Encoding MP3… this can take a few seconds.');
    blob = await encodeMp3(buffer, 192);
    mime = 'audio/mpeg';
  }
  onProgress?.('Done');
  return {
    blob,
    fileName: `${fileNameBase}.${format}`,
    mime,
    duration: buffer.duration,
    sampleRate: buffer.sampleRate,
    normalizedDb,
    tailSeconds: plan.tail,
  };
}

// ------------------------------------------------------------------ backup

export const BACKUP_FORMAT = 'mogar-studio-backup';
export const BACKUP_VERSION = 1;

interface BackupAudioEntry {
  id: string;
  mime: string;
  duration: number;
  sampleRate: number;
  channels: number;
  peaks: number[];
  file: string;
}

interface BackupPayload {
  format: string;
  version: number;
  exportedAt: string;
  project: { name: string; tracks: Track[] };
  audio: BackupAudioEntry[];
}

/** Builds a single-file backup that contains the project and every original take. */
export async function buildProjectBackup(project: Project): Promise<Blob> {
  const audioIds = new Set<string>();
  for (const track of project.tracks) for (const clip of track.clips) audioIds.add(clip.audioId);
  const files: Record<string, Uint8Array> = {};
  const audio: BackupAudioEntry[] = [];
  for (const id of audioIds) {
    const rec = await getAudioRecord(id);
    if (!rec) {
      throw new Error('A recording needed for this backup is missing from device storage.');
    }
    const data = new Uint8Array(await rec.blob.arrayBuffer());
    const file = `audio/${id}`;
    files[file] = data;
    audio.push({
      id,
      mime: rec.mime,
      duration: rec.duration,
      sampleRate: rec.sampleRate,
      channels: rec.channels,
      peaks: Array.from(rec.peaks ?? []),
      file,
    });
  }
  const payload: BackupPayload = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    project: { name: project.name, tracks: clone(project.tracks) },
    audio,
  };
  files['project.json'] = strToU8(JSON.stringify(payload));
  const zipped = zipSync(files, { level: 0 });
  return new Blob([zipped as unknown as BlobPart], { type: 'application/zip' });
}

function safeNumber(value: unknown, fallback: number, min = -Infinity, max = Infinity): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
}

export interface ImportedBackup {
  project: Project;
  audio: AudioRecord[];
}

/** Validates and converts a backup file into a fresh project and audio records (not yet saved). */
export function parseProjectBackup(arrayBuffer: ArrayBuffer): ImportedBackup {
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(new Uint8Array(arrayBuffer));
  } catch {
    throw new Error('That file is not a Mogar Studio backup. Choose a .mogar file made with “Back up”.');
  }
  const rawJson = unzipped['project.json'];
  if (!rawJson) throw new Error('The backup file is incomplete (project data is missing).');
  let payload: BackupPayload;
  try {
    payload = JSON.parse(strFromU8(rawJson)) as BackupPayload;
  } catch {
    throw new Error('The backup file is damaged and cannot be read.');
  }
  if (!payload || payload.format !== BACKUP_FORMAT || payload.version !== BACKUP_VERSION) {
    throw new Error('This backup was made by a different version of Mogar Studio and cannot be opened.');
  }
  if (!payload.project || !Array.isArray(payload.project.tracks) || !Array.isArray(payload.audio)) {
    throw new Error('The backup file is incomplete.');
  }

  const idMap = new Map<string, string>();
  const audio: AudioRecord[] = [];
  const now = Date.now();
  for (const entry of payload.audio) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.file !== 'string') continue;
    const bytes = unzipped[entry.file];
    if (!bytes) throw new Error('The backup is missing a recording. It may be damaged.');
    const newId = uid('aud');
    idMap.set(entry.id, newId);
    const mime = typeof entry.mime === 'string' && entry.mime ? entry.mime : 'audio/wav';
    const peaks = Array.isArray(entry.peaks) ? entry.peaks.map((v) => safeNumber(v, 0, 0, 1)) : [];
    audio.push({
      id: newId,
      projectId: null,
      blob: new Blob([bytes as unknown as BlobPart], { type: mime }),
      mime,
      duration: safeNumber(entry.duration, 0, 0),
      sampleRate: safeNumber(entry.sampleRate, 44100, 8000, 192000),
      channels: Math.round(safeNumber(entry.channels, 1, 1, 2)),
      peaks,
      createdAt: now,
    });
  }

  const validTypes = new Set<string>(TRACK_TYPES.map((t) => t.key));
  const tracks: Track[] = [];
  for (const rawTrack of payload.project.tracks as Partial<Track>[]) {
    if (!rawTrack || typeof rawTrack !== 'object') continue;
    const type: TrackType = validTypes.has(String(rawTrack.type)) ? (rawTrack.type as TrackType) : 'other';
    const clips: Clip[] = [];
    const rawClips = Array.isArray(rawTrack.clips) ? rawTrack.clips : [];
    for (const rawClip of rawClips as Partial<Clip>[]) {
      if (!rawClip || typeof rawClip.audioId !== 'string') continue;
      const mapped = idMap.get(rawClip.audioId);
      if (!mapped) throw new Error('The backup is missing a recording. It may be damaged.');
      const rec = audio.find((a) => a.id === mapped);
      const maxDur = rec && rec.duration > 0 ? rec.duration : Infinity;
      const sourceStart = safeNumber(rawClip.sourceStart, 0, 0, maxDur);
      const sourceEnd = safeNumber(rawClip.sourceEnd, 0, 0, maxDur);
      if (sourceEnd - sourceStart < 0.01) continue;
      clips.push({
        id: uid('clp'),
        audioId: mapped,
        name: typeof rawClip.name === 'string' && rawClip.name.trim() ? rawClip.name.slice(0, 40) : 'Take',
        start: safeNumber(rawClip.start, 0, 0),
        sourceStart,
        sourceEnd,
      });
    }
    tracks.push({
      id: uid('trk'),
      name: typeof rawTrack.name === 'string' && rawTrack.name.trim() ? rawTrack.name.slice(0, 40) : 'Track',
      type,
      volume: safeNumber(rawTrack.volume, 0, -36, 6),
      pan: safeNumber(rawTrack.pan, 0, -1, 1),
      gain: safeNumber(rawTrack.gain, 0, -12, 12),
      eqLow: safeNumber(rawTrack.eqLow, 0, -12, 12),
      eqMid: safeNumber(rawTrack.eqMid, 0, -12, 12),
      eqHigh: safeNumber(rawTrack.eqHigh, 0, -12, 12),
      reverb: safeNumber(rawTrack.reverb, 0, 0, 1),
      delay: safeNumber(rawTrack.delay, 0, 0, 1),
      distortion: safeNumber(rawTrack.distortion, 0, 0, 1),
      mute: Boolean(rawTrack.mute),
      solo: Boolean(rawTrack.solo),
      clips,
    });
  }

  const name =
    typeof payload.project.name === 'string' && payload.project.name.trim()
      ? payload.project.name.trim().slice(0, 60)
      : 'Imported Song';
  const project: Project = {
    id: uid('prj'),
    name,
    createdAt: now,
    updatedAt: now,
    tracks,
  };
  if (project.tracks.length === 0) {
    project.tracks.push({
      id: uid('trk'),
      name: 'Guitar 1',
      type: 'guitar',
      volume: 0,
      pan: 0,
      gain: 0,
      eqLow: 0,
      eqMid: 0,
      eqHigh: 0,
      reverb: 0,
      delay: 0,
      distortion: 0,
      mute: false,
      solo: false,
      clips: [],
    });
  }
  return { project, audio };
}

/** Ensures peaks exist for an imported recording whose waveform data was absent. */
export function peaksForBuffer(buffer: AudioBuffer): number[] {
  return computePeaksFromBuffer(buffer);
}

export { PEAKS_PER_SEC };
