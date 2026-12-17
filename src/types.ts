export type TrackType =
  | 'guitar'
  | 'bass'
  | 'vocals'
  | 'lead'
  | 'rhythm'
  | 'backing'
  | 'other';

export interface Clip {
  id: string;
  audioId: string;
  name: string;
  /** Timeline position of the clip start, in seconds. */
  start: number;
  /** First second used from the original recording. */
  sourceStart: number;
  /** End second used from the original recording (exclusive). */
  sourceEnd: number;
}

export interface Track {
  id: string;
  name: string;
  type: TrackType;
  /** Output fader in dB. */
  volume: number;
  /** -1 = left, 0 = centre, 1 = right. */
  pan: number;
  /** Input gain in dB. */
  gain: number;
  eqLow: number;
  eqMid: number;
  eqHigh: number;
  /** Wet mix, 0..1. */
  reverb: number;
  delay: number;
  distortion: number;
  mute: boolean;
  solo: boolean;
  clips: Clip[];
}

export interface Project {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  tracks: Track[];
}

export interface AudioRecord {
  id: string;
  projectId: string | null;
  blob: Blob;
  mime: string;
  duration: number;
  sampleRate: number;
  channels: number;
  /** Waveform peak values (0..1), PEAKS_PER_SEC values per second. */
  peaks: number[];
  createdAt: number;
}

export interface ProjectSnapshot {
  name: string;
  tracks: Track[];
}

export interface TrackTypeInfo {
  key: TrackType;
  label: string;
  short: string;
  color: string;
  autoName: string;
}

export const TRACK_TYPES: TrackTypeInfo[] = [
  { key: 'guitar', label: 'Guitar', short: 'GTR', color: '#57ffc6', autoName: 'Guitar' },
  { key: 'bass', label: 'Bass', short: 'BAS', color: '#2fe0ae', autoName: 'Bass' },
  { key: 'vocals', label: 'Vocals', short: 'VOX', color: '#b9ffe6', autoName: 'Vocals' },
  { key: 'lead', label: 'Lead Guitar', short: 'LEAD', color: '#3df3bb', autoName: 'Lead Guitar' },
  { key: 'rhythm', label: 'Rhythm Guitar', short: 'RHY', color: '#25c79a', autoName: 'Rhythm Guitar' },
  { key: 'backing', label: 'Backing Vocals', short: 'BGV', color: '#8fffd9', autoName: 'Backing Vocals' },
  { key: 'other', label: 'Other Instrument', short: 'OTH', color: '#1fa984', autoName: 'Other' },
];

export const PEAKS_PER_SEC = 100;
export const MIN_CLIP_SECONDS = 0.1;
export const MAX_HISTORY = 60;

export function trackTypeInfo(type: TrackType): TrackTypeInfo {
  return TRACK_TYPES.find((t) => t.key === type) ?? TRACK_TYPES[TRACK_TYPES.length - 1];
}

export function uid(prefix = ''): string {
  let id: string;
  try {
    id = crypto.randomUUID();
  } catch {
    id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
  return prefix ? `${prefix}_${id}` : id;
}

export function createTrack(type: TrackType, name: string): Track {
  return {
    id: uid('trk'),
    name,
    type,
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
  };
}

export function createProject(name: string): Project {
  const now = Date.now();
  return {
    id: uid('prj'),
    name,
    createdAt: now,
    updatedAt: now,
    tracks: [createTrack('guitar', 'Guitar 1')],
  };
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function clipDuration(clip: Clip): number {
  return Math.max(0, clip.sourceEnd - clip.sourceStart);
}

export function clipEnd(clip: Clip): number {
  return clip.start + clipDuration(clip);
}

export function projectEnd(project: Project): number {
  let end = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      end = Math.max(end, clipEnd(clip));
    }
  }
  return end;
}

export function projectHasAudio(project: Project): boolean {
  return project.tracks.some((t) => t.clips.length > 0);
}

export function formatTime(seconds: number, tenths = false): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const whole = Math.floor(seconds);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  if (tenths) {
    const t = Math.floor((seconds - whole) * 10);
    return `${m}:${String(s).padStart(2, '0')}.${t}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDb(db: number, digits = 1): string {
  if (Math.abs(db) < 0.05) return '0 dB';
  return `${db > 0 ? '+' : ''}${db.toFixed(digits)} dB`;
}

export function formatPan(pan: number): string {
  const p = Math.round(pan * 100);
  if (p === 0) return 'Centre';
  return `${p < 0 ? 'L' : 'R'} ${Math.abs(p)}`;
}

export function sanitizeFileName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 60);
  return cleaned || 'Mogar Song';
}

export function nextTrackName(project: Project, type: TrackType): string {
  const info = trackTypeInfo(type);
  const count = project.tracks.filter((t) => t.type === type).length;
  return `${info.autoName} ${count + 1}`;
}

export function nextClipName(track: Track): string {
  let max = 0;
  for (const clip of track.clips) {
    const m = /^Take (\d+)/.exec(clip.name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `Take ${max + 1}`;
}
