import './style.css';

import { AudioEngine, type EngineState, type TakeResult } from './audio/engine';
import { exportSong } from './audio/export';
import { computePeaks, encodeWav } from './audio/wav';
import {
  cleanupUnreferencedAudio,
  deleteAudioRecord,
  deleteProjectRecord,
  getAudioRecord,
  getAllProjects,
  getProject,
  isQuotaError,
  putAudioRecord,
  putProject,
  requestPersistentStorage,
  type StorageInfo,
} from './db';
import { icon, trackGlyph } from './icons';
import { confirmDialog, hasOpenModal, hideBusy, openModal, promptText, setBusy, showBusy, toast } from './modals';
import { openAddTrackModal } from './add-track-ui';
import { openExportModal } from './export-ui';
import {
  mountProjectsLibrary,
  openProjectsModal,
  type LibraryPanel,
  type ProjectsApi,
} from './projects-ui';
import { initShell, type Els } from './shell';
import {
  MAX_HISTORY,
  MIN_CLIP_SECONDS,
  clone,
  clipDuration,
  clipEnd,
  createProject,
  createTrack,
  formatTime,
  nextClipName,
  projectEnd,
  trackTypeInfo,
  uid,
  type AudioRecord,
  type Clip,
  type Project,
  type ProjectSnapshot,
  type Track,
  type TrackType,
} from './types';
import {
  MIX_ORDER,
  PARAMS,
  clamp,
  downloadBlob,
  esc,
  hasAnyFx,
  inputValueFor,
  paramDisplay,
  renderParamControl,
  setHTMLIfChanged,
  setTextIfChanged,
  snap,
  storeValueFor,
  type ParamKey,
} from './ui';
import { buildRulerTicks, drawClipWaveform, getScaleSteps } from './waveform';

import { handleEngineChange, handleTakeReady, renderAll, syncEngineUI, updateSelectionUI } from './studio-render';
import { showProjects } from './studio-edit';
import { boot } from './studio-controls';

// ------------------------------------------------------------------ types

type SaveState = 'saved' | 'saving' | 'dirty' | 'error';
export type StudioTab = 'record' | 'tracks' | 'mixer' | 'effects' | 'library';

interface CachedAudio {
  record: AudioRecord;
  buffer: AudioBuffer;
  peaks: number[];
}

interface AppState {
  project: Project | null;
  loaded: boolean;
  tab: StudioTab;
  selectedTrackId: string | null;
  selectedClip: { trackId: string; clipId: string } | null;
  armedTrackId: string | null;
  clipboard: Clip | null;
  scissorMode: boolean;
  openMix: Set<string>;
  pxPerSec: number;
  timelineSeconds: number;
  scrollLeft: number;
  undoStack: ProjectSnapshot[];
  redoStack: ProjectSnapshot[];
  saveState: SaveState;
  saveError: string;
  isScrubbing: boolean;
  lastManualScrollAt: number;
  rangeSnapshots: Map<string, ProjectSnapshot>;
}

export const LS_CURRENT = 'mogar.currentProjectId';
export const LS_ZOOM = 'mogar.zoom';
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 200;

export const state: AppState = {
  project: null,
  loaded: false,
  tab: 'record',
  selectedTrackId: null,
  selectedClip: null,
  armedTrackId: null,
  clipboard: null,
  scissorMode: false,
  openMix: new Set<string>(),
  pxPerSec: 44,
  timelineSeconds: 30,
  scrollLeft: 0,
  undoStack: [],
  redoStack: [],
  saveState: 'saved',
  saveError: '',
  isScrubbing: false,
  lastManualScrollAt: 0,
  rangeSnapshots: new Map(),
};

export const audioCache = new Map<string, CachedAudio>();
const missingAudio = new Set<string>();
export let buffersMap = new Map<string, AudioBuffer>();

export let editRevision = 0;
export let savedRevision = 0;
export let saveInFlight: Promise<void> | null = null;

export const engine = new AudioEngine({
  onChange: () => handleEngineChange(),
  onTakeReady: (take) => handleTakeReady(take),
  onError: (message) => toast(message, 'error'),
  onTakeDiscarded: (message) => toast(message, 'warn'),
  onLoopDisabled: () => {},
});

/** Mutable values shared by the studio modules. */
export const shared = {
  els: undefined as unknown as Els,
  saveTimer: null as number | null,
  persistAsked: false,
  laneClickBlockedUntil: 0,
  memoryOnlyAudio: false,
  libraryPanel: null as LibraryPanel | null,
  libraryMounted: false,
};


export function P(): Project {
  if (!state.project) throw new Error('No project is open.');
  return state.project;
}

export function findTrack(trackId: string | null | undefined): Track | undefined {
  if (!state.project || !trackId) return undefined;
  return state.project.tracks.find((t) => t.id === trackId);
}

export function findClip(trackId: string | null | undefined, clipId: string | null | undefined): { track: Track; clip: Clip } | null {
  const track = findTrack(trackId);
  if (!track || !clipId) return null;
  const clip = track.clips.find((c) => c.id === clipId);
  return clip ? { track, clip } : null;
}

function findClipAnywhere(clipId: string | null | undefined): { track: Track; clip: Clip } | null {
  if (!state.project || !clipId) return null;
  for (const track of state.project.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return null;
}

export function readZoom(): number {
  const raw = Number(localStorage.getItem(LS_ZOOM));
  if (Number.isFinite(raw) && raw >= MIN_ZOOM && raw <= MAX_ZOOM) return raw;
  return 44;
}

// ------------------------------------------------------------------ saving

export function updateSaveBadge(): void {
  const labels: Record<SaveState, string> = {
    saved: 'Saved on device',
    saving: 'Saving…',
    dirty: 'Saving…',
    error: 'Save failed',
  };
  shared.els.saveState.textContent = labels[state.saveState];
  shared.els.saveState.className = `save-state save-${state.saveState}`;
  shared.els.saveState.title =
    state.saveState === 'error'
      ? state.saveError
      : state.saveState === 'saved'
        ? 'All changes are stored on this device.'
        : 'Changes are saved automatically.';
  if (state.saveState === 'error') {
    shared.els.saveBanner.hidden = false;
    shared.els.saveBanner.innerHTML = `<div class="save-banner-text">${icon('alert', 18)}<span id="save-banner-msg"></span></div><button type="button" class="btn btn-small btn-red" id="save-banner-btn">Open Songs</button>`;
    const msg = shared.els.saveBanner.querySelector<HTMLElement>('#save-banner-msg');
    if (msg) msg.textContent = state.saveError;
    shared.els.saveBanner.querySelector<HTMLButtonElement>('#save-banner-btn')?.addEventListener('click', () => {
      void showProjects();
    });
  } else {
    shared.els.saveBanner.hidden = true;
  }
}

function setSaveState(next: SaveState): void {
  state.saveState = next;
  updateSaveBadge();
}

function storageErrorMessage(err: unknown): string {
  if (isQuotaError(err)) {
    return 'Device storage is full. This song could not be saved. Back up the song, delete old songs, or free space, then try again.';
  }
  if (err instanceof Error && /blocked|version/i.test(err.message)) {
    return 'Local storage is blocked by another tab. Close other Mogar Studio tabs and reload this page.';
  }
  return 'The song could not be saved to this device. Use Export or Back up now so you do not lose your work.';
}

export function handleStorageError(err: unknown, override?: string): void {
  console.error('Storage error', err);
  state.saveError = override ?? storageErrorMessage(err);
  setSaveState('error');
  toast(state.saveError, 'error', 9000);
}

function scheduleSave(delay = 500): void {
  if (!state.loaded) return;
  if (shared.saveTimer !== null) window.clearTimeout(shared.saveTimer);
  shared.saveTimer = window.setTimeout(() => {
    shared.saveTimer = null;
    void saveNow();
  }, delay);
  if (state.saveState !== 'error') setSaveState(editRevision === savedRevision ? 'saved' : 'saving');
  else updateSaveBadge();
}

export function markChanged(): void {
  editRevision++;
  scheduleSave();
}

export async function saveNow(): Promise<void> {
  if (!state.loaded || !state.project) return;
  if (shared.saveTimer !== null) {
    window.clearTimeout(shared.saveTimer);
    shared.saveTimer = null;
  }
  if (saveInFlight) {
    await saveInFlight;
    if (editRevision > savedRevision && state.loaded && state.saveState !== 'error') return saveNow();
    return;
  }
  const rev = editRevision;
  const payload = clone(state.project);
  if (state.saveState !== 'error') setSaveState('saving');
  const task = (async () => {
    try {
      state.project!.updatedAt = Date.now();
      payload.updatedAt = state.project!.updatedAt;
      await putProject(payload);
      savedRevision = Math.max(savedRevision, rev);
      if (shared.memoryOnlyAudio) {
        state.saveError = 'A recording is in memory only and could not be saved to device storage. Export the song now to keep the take, or free space and reload.';
        setSaveState('error');
      } else {
        setSaveState(editRevision === rev ? 'saved' : 'saving');
      }
    } catch (err) {
      handleStorageError(err);
    }
  })();
  saveInFlight = task;
  try {
    await task;
  } finally {
    if (saveInFlight === task) saveInFlight = null;
  }
  if (editRevision > savedRevision && state.loaded && state.saveState !== 'error') scheduleSave(80);
}

export async function flushSave(): Promise<void> {
  if (!state.loaded) return;
  if (shared.saveTimer !== null) {
    window.clearTimeout(shared.saveTimer);
    shared.saveTimer = null;
  }
  await saveNow();
  if (editRevision > savedRevision && state.saveState !== 'error') await saveNow();
}

// ------------------------------------------------------------- project load

function stopAllForProjectChange(): void {
  if (shared.saveTimer !== null) {
    window.clearTimeout(shared.saveTimer);
    shared.saveTimer = null;
  }
  engine.stopPlaybackIfNeeded();
  engine.setLoop(false);
  engine.stop();
}

async function decodeProjectAudio(project: Project): Promise<void> {
  const ids = new Set<string>();
  for (const track of project.tracks) for (const clip of track.clips) ids.add(clip.audioId);
  audioCache.clear();
  missingAudio.clear();
  buffersMap = new Map();
  const ctx = engine.getContext();
  let i = 0;
  for (const id of ids) {
    i++;
    if (ids.size > 2) setBusy(`Loading recordings… ${i}/${ids.size}`);
    let rec: AudioRecord | undefined;
    try {
      rec = await getAudioRecord(id);
    } catch (err) {
      console.error('Audio lookup failed', err);
    }
    if (!rec) {
      missingAudio.add(id);
      continue;
    }
    try {
      const data = await rec.blob.arrayBuffer();
      const buffer = await ctx.decodeAudioData(data);
      const peaks = rec.peaks && rec.peaks.length ? rec.peaks : computePeaks(
        Array.from({ length: buffer.numberOfChannels }, (_, ch) => buffer.getChannelData(ch)),
        buffer.sampleRate,
      );
      audioCache.set(id, { record: rec, buffer, peaks });
      buffersMap.set(id, buffer);
    } catch (err) {
      console.error('Could not decode audio', id, err);
      missingAudio.add(id);
    }
  }
}

export async function loadProjectIntoStudio(target: Project): Promise<void> {
  state.loaded = false;
  if (shared.saveTimer !== null) {
    window.clearTimeout(shared.saveTimer);
    shared.saveTimer = null;
  }
  engine.stopPlaybackIfNeeded();
  engine.setLoop(false);
  engine.setTracks([]);

  await decodeProjectAudio(target);

  state.project = target;
  state.selectedTrackId = target.tracks[0]?.id ?? null;
  state.armedTrackId = state.selectedTrackId;
  state.selectedClip = null;
  state.clipboard = null;
  state.scissorMode = false;
  state.openMix.clear();
  state.undoStack = [];
  state.redoStack = [];
  state.rangeSnapshots.clear();
  state.scrollLeft = 0;
  state.timelineSeconds = 30;
  state.isScrubbing = false;
  state.lastManualScrollAt = 0;
  editRevision = 0;
  savedRevision = 0;
  state.saveError = '';
  shared.memoryOnlyAudio = false;

  engine.playhead = 0;
  engine.setTracks(target.tracks);
  engine.setAudioBuffers(buffersMap);
  try {
    localStorage.setItem(LS_CURRENT, target.id);
  } catch {
    // Remembering the last song is optional.
  }

  state.loaded = true;
  setSaveState('saved');
  renderAll();

  if (missingAudio.size > 0) {
    toast(
      `${missingAudio.size} recording${missingAudio.size === 1 ? '' : 's'} could not be loaded from device storage. Those clips are marked missing and will not play. Restore a backup if you have one.`,
      'error',
      9000,
    );
  }
}

export async function switchToProject(target: Project): Promise<void> {
  showBusy('Loading song and audio…');
  try {
    await loadProjectIntoStudio(target);
  } catch (err) {
    console.error('Open failed', err);
    toast(err instanceof Error ? err.message : 'The song could not be opened.', 'error');
  } finally {
    hideBusy();
  }
}

export async function openProjectById(id: string): Promise<boolean> {
  if (engine.isBusyRecording()) {
    toast('Stop recording before switching songs.', 'warn');
    return false;
  }
  if (!state.project) return false;
  if (id === state.project.id && state.loaded) return true;
  await flushSave();
  if (state.saveState === 'error') {
    toast('This song could not be saved yet. Free some storage or back it up before switching songs.', 'error');
    return false;
  }
  let target: Project | undefined;
  try {
    target = await getProject(id);
  } catch (err) {
    console.error(err);
  }
  if (!target) {
    toast('That song could not be found in device storage.', 'error');
    return false;
  }
  await switchToProject(target);
  void cleanupUnreferencedAudio().catch(() => {});
  return true;
}

export async function createAndOpenProject(name: string): Promise<boolean> {
  if (engine.isBusyRecording()) {
    toast('Stop recording before starting a new song.', 'warn');
    return false;
  }
  await flushSave();
  if (state.saveState === 'error') {
    toast('The current song could not be saved yet. Free some storage or back it up before starting a new song.', 'error');
    return false;
  }
  showBusy('Creating song…');
  try {
    const project = createProject(name.trim().slice(0, 60) || 'Untitled Song');
    await putProject(project);
    hideBusy();
    await switchToProject(project);
    void cleanupUnreferencedAudio().catch(() => {});
    toast('New song ready. Press the record button to record your first track.', 'success', 4500);
    return true;
  } catch (err) {
    hideBusy();
    handleStorageError(err);
    return false;
  }
}

// ----------------------------------------------------------------- history

export function snapshot(): ProjectSnapshot {
  return { name: P().name, tracks: clone(P().tracks) };
}

export function pushHistory(before: ProjectSnapshot): void {
  state.undoStack.push(before);
  if (state.undoStack.length > MAX_HISTORY) state.undoStack.shift();
  state.redoStack = [];
  updateHistoryButtons();
}

export function updateHistoryButtons(): void {
  if (!shared.els) return;
  const blocked = isRecorderLocked();
  shared.els.btnUndo.disabled = blocked || state.undoStack.length === 0;
  shared.els.btnRedo.disabled = blocked || state.redoStack.length === 0;
  shared.els.btnUndo.title = state.undoStack.length ? `Undo (${state.undoStack.length} step${state.undoStack.length === 1 ? '' : 's'} available)` : 'Nothing to undo';
  shared.els.btnRedo.title = state.redoStack.length ? `Redo (${state.redoStack.length} step${state.redoStack.length === 1 ? '' : 's'} available)` : 'Nothing to redo';
}

export function isRecorderLocked(): boolean {
  return engine.isBusyRecording();
}

function validateAfterRestore(): void {
  const tracks = P().tracks;
  if (!tracks.some((t) => t.id === state.selectedTrackId)) {
    state.selectedTrackId = tracks[0]?.id ?? null;
  }
  if (state.armedTrackId && !tracks.some((t) => t.id === state.armedTrackId)) {
    state.armedTrackId = state.selectedTrackId;
  }
  if (state.selectedClip && !findClip(state.selectedClip.trackId, state.selectedClip.clipId)) {
    state.selectedClip = null;
    state.scissorMode = false;
  }
  if (state.openMix.size) {
    const ids = new Set(tracks.map((t) => t.id));
    for (const id of [...state.openMix]) if (!ids.has(id)) state.openMix.delete(id);
  }
  state.rangeSnapshots.clear();
}

export function syncLoopAfterEdit(): void {
  const loop = engine.getLoop();
  if (!loop.enabled) return;
  if (!loop.clipId) {
    engine.disableLoop();
    return;
  }
  const found = findClipAnywhere(loop.clipId);
  if (!found) {
    engine.disableLoop();
    return;
  }
  const end = clipEnd(found.clip);
  if (Math.abs(loop.start - found.clip.start) > 0.0005 || Math.abs(loop.end - end) > 0.0005) {
    engine.setLoop(true, found.clip.start, end, loop.clipId);
  }
}

function restoreSnapshot(snapToRestore: ProjectSnapshot): void {
  const project = P();
  project.name = snapToRestore.name;
  project.tracks = clone(snapToRestore.tracks);
  validateAfterRestore();
  engine.setTracks(project.tracks);
  syncLoopAfterEdit();
  markChanged();
  updateProjectHeader();
  renderAll();
}

export function undo(): void {
  if (isRecorderLocked() || engine.state === 'finalizing') {
    toast('Stop recording before undoing.', 'warn');
    return;
  }
  const prev = state.undoStack.pop();
  if (!prev) {
    toast('Nothing to undo.', 'info', 1800);
    return;
  }
  engine.stopPlaybackIfNeeded();
  state.redoStack.push(snapshot());
  restoreSnapshot(prev);
  toast('Undid the last edit.', 'info', 1600);
}

export function redo(): void {
  if (isRecorderLocked() || engine.state === 'finalizing') {
    toast('Stop recording before redoing.', 'warn');
    return;
  }
  const next = state.redoStack.pop();
  if (!next) {
    toast('Nothing to redo.', 'info', 1800);
    return;
  }
  engine.stopPlaybackIfNeeded();
  state.undoStack.push(snapshot());
  restoreSnapshot(next);
  toast('Redid the edit.', 'info', 1600);
}

// ---------------------------------------------------------------- render

export function updateProjectHeader(): void {
  if (!state.project) return;
  setTextIfChanged(shared.els.projectName, state.project.name);
  document.title = `${state.project.name} — Mogar Studio`;
  shared.els.btnProjectTitle.title = 'Open your songs';
}

function layoutClipRows(clips: Clip[]): { rowOf: Map<string, number>; rows: number } {
  const sorted = [...clips].sort((a, b) => a.start - b.start || clipEnd(b) - clipEnd(a));
  const rowEnds: number[] = [];
  const rowOf = new Map<string, number>();
  for (const clip of sorted) {
    let row = rowEnds.findIndex((end) => end <= clip.start + 0.0005);
    if (row === -1) {
      row = rowEnds.length;
      rowEnds.push(0);
    }
    rowEnds[row] = clipEnd(clip);
    rowOf.set(clip.id, row);
  }
  return { rowOf, rows: Math.max(1, rowEnds.length) };
}

export function allScrollers(): HTMLElement[] {
  return [shared.els.rulerScroll, ...Array.from(shared.els.tracks.querySelectorAll<HTMLElement>('.lane-scroll'))];
}

export function applyScroll(value: number): void {
  const max = Math.max(0, shared.els.rulerScroll.scrollWidth - shared.els.rulerScroll.clientWidth);
  const next = clamp(value, 0, max);
  state.scrollLeft = next;
  for (const scroller of allScrollers()) {
    if (Math.abs(scroller.scrollLeft - next) > 0.5) scroller.scrollLeft = next;
  }
}

function setScrollFromUser(value: number): void {
  state.lastManualScrollAt = performance.now();
  applyScroll(value);
}

function computeTimelineSeconds(viewportW: number): number {
  const end = projectEnd(P());
  let sec = Math.max(30, Math.ceil((end + 8) / 10) * 10);
  const st = engine.state;
  if (st === 'recording' || (st === 'paused' && engine.pausedMode === 'recording')) {
    sec = Math.max(sec, Math.ceil((engine.getPosition() + 12) / 10) * 10);
  }
  sec = Math.max(sec, Math.ceil(viewportW / state.pxPerSec));
  return sec;
}

function renderRulerTrack(): number {
  const viewportW = shared.els.rulerScroll.clientWidth || shared.els.tracks.clientWidth || 360;
  const contentWidth = Math.max(state.timelineSeconds * state.pxPerSec, viewportW);
  shared.els.rulerTrack.style.width = `${contentWidth}px`;
  shared.els.rulerTrack.innerHTML =
    buildRulerTicks(state.timelineSeconds, state.pxPerSec) +
    '<div class="ruler-playhead" aria-hidden="true"><span class="ruler-cap"></span></div>';
  return contentWidth;
}

function updateTimelineGeometry(): void {
  const viewportW = shared.els.rulerScroll.clientWidth || shared.els.tracks.clientWidth || 360;
  const contentWidth = renderRulerTrack();
  shared.els.tracks.querySelectorAll<HTMLElement>('.lane').forEach((lane) => {
    lane.style.width = `${contentWidth}px`;
  });
  const max = Math.max(0, contentWidth - viewportW);
  applyScroll(clamp(state.scrollLeft, 0, max));
}

export function extendTimelineTo(seconds: number): void {
  if (seconds <= state.timelineSeconds) return;
  state.timelineSeconds = Math.ceil(seconds / 10) * 10;
  updateTimelineGeometry();
}

function trackCardHtml(track: Track, contentWidth: number): string {
  const info = trackTypeInfo(track.type);
  const pps = state.pxPerSec;
  const { rowOf, rows } = layoutClipRows(track.clips);
  const laneHeight = Math.max(78, 16 + rows * 54);
  const armed = state.armedTrackId === track.id;
  const selected = state.selectedTrackId === track.id;
  const mixOpen = state.openMix.has(track.id) || state.tab === 'mixer' || state.tab === 'effects';
  const fxDot = hasAnyFx(track) ? '<i class="fx-dot" title="Effects are on"></i>' : '';

  const clipsHtml = track.clips
    .map((clip) => {
      const row = rowOf.get(clip.id) ?? 0;
      const dur = clipDuration(clip);
      const width = Math.max(6, dur * pps);
      const missing = !audioCache.has(clip.audioId);
      const label = missing
        ? `${clip.name}, missing audio`
        : `${clip.name}, ${formatTime(clip.start, true)} to ${formatTime(clipEnd(clip), true)}`;
      return `<div class="clip ${missing ? 'clip-missing' : ''}" data-clip-id="${clip.id}" style="left:${clip.start * pps}px;width:${width}px;top:${8 + row * 54}px;height:46px" role="button" tabindex="0" aria-label="${esc(label)}">
        <canvas class="clip-wave" aria-hidden="true"></canvas>
        <div class="clip-label"><span class="clip-name">${esc(clip.name)}</span><span class="clip-dur">${missing ? 'MISSING' : formatTime(dur, true)}</span></div>
      </div>`;
    })
    .join('');

  const emptyHint = `<div class="lane-empty"><span>No takes yet. Press <strong>REC</strong> to arm this track, then press the record button.</span></div>`;

  const mixPanel = mixOpen
    ? `<div class="mix-panel">
        <div class="mix-grid">${MIX_ORDER.map((key) => renderParamControl(track, key)).join('')}</div>
        <div class="mix-foot"><span>Effects change playback and export only. Originals stay untouched.</span><button type="button" class="chip-btn" data-action="reset-fx">Reset FX</button></div>
      </div>`
    : '';

  return `<article class="track-card ${selected ? 'track-selected' : ''} ${armed ? 'track-armed' : ''}" data-track-id="${track.id}" style="--tc:${info.color}" aria-label="${esc(track.name)} track">
    <div class="track-head">
      <div class="track-id">
        <span class="track-badge" aria-hidden="true">${trackGlyph(track.type)}</span>
        <button type="button" class="track-name-btn" data-action="rename-track" title="Rename track"><span class="track-name">${esc(track.name)}</span>${icon('pencil', 12)}</button>
        <span class="track-type">${info.label}</span>
      </div>
      <div class="track-head-actions">
        <button type="button" class="mix-btn ${mixOpen ? 'active' : ''}" data-action="toggle-mix" aria-expanded="${mixOpen}" title="Show volume, pan and effects for this track">${icon('sliders', 16)}<span>MIX</span>${fxDot}</button>
        <button type="button" class="icon-btn icon-danger" data-action="delete-track" aria-label="Delete ${esc(track.name)}" title="Delete track">${icon('trash', 17)}</button>
      </div>
    </div>
    <div class="track-controls" role="group" aria-label="${esc(track.name)} recording controls">
      <button type="button" class="qbtn q-arm ${armed ? 'armed' : ''}" data-action="arm" aria-pressed="${armed}" aria-label="${armed ? 'Disarm' : 'Arm'} ${esc(track.name)} for recording" title="Arm this track for recording"><span class="q-dot" aria-hidden="true"></span><span class="q-label">${armed ? 'ARMED' : 'REC'}</span></button>
      <button type="button" class="qbtn q-mute ${track.mute ? 'active' : ''}" data-action="mute" aria-pressed="${track.mute}" aria-label="Mute ${esc(track.name)}" title="Mute this track"><span class="q-label">MUTE</span></button>
      <button type="button" class="qbtn q-solo ${track.solo ? 'active' : ''}" data-action="solo" aria-pressed="${track.solo}" aria-label="Solo ${esc(track.name)}" title="Play only soloed tracks"><span class="q-label">SOLO</span></button>
      <button type="button" class="qbtn q-hear" data-action="audition" aria-pressed="false" aria-label="Hear only ${esc(track.name)}" title="Hear only this track from the playhead">${icon('headphones', 16)}<span class="q-label">HEAR</span></button>
    </div>
    ${renderParamControl(track, 'volume', 'param-volume')}
    ${mixPanel}
    <div class="lane-scroll timeline-scroll" data-track-lane>
      <div class="lane" style="width:${contentWidth}px;height:${laneHeight}px" role="group" aria-label="${esc(track.name)} timeline">
        <div class="loop-overlay" hidden></div>
        ${track.clips.length === 0 ? emptyHint : ''}
        ${clipsHtml}
        <div class="live-rec" hidden><span class="live-rec-tag">REC</span></div>
        <div class="playhead" aria-hidden="true"></div>
      </div>
    </div>
  </article>`;
}

export function renderArrangement(): void {
  if (!state.loaded || !state.project) return;
  const viewportW = shared.els.rulerScroll.clientWidth || shared.els.tracks.clientWidth || 360;
  state.timelineSeconds = computeTimelineSeconds(viewportW);
  const contentWidth = renderRulerTrack();
  const { gridStep } = getScaleSteps(state.pxPerSec);
  shared.els.tracks.style.setProperty('--grid', `${gridStep * state.pxPerSec}px`);

  if (state.project.tracks.length === 0) {
    shared.els.tracks.innerHTML = `<div class="empty-studio">${icon('wave', 34)}<h2>No tracks yet</h2><p>Add a track to start recording your song.</p></div>`;
  } else {
    shared.els.tracks.innerHTML = state.project.tracks.map((t) => trackCardHtml(t, contentWidth)).join('');
  }
  drawAllClipWaveforms();
  const max = Math.max(0, contentWidth - viewportW);
  state.scrollLeft = clamp(state.scrollLeft, 0, max);
  applyScroll(state.scrollLeft);
  updateSelectionUI();
  syncEngineUI();
}

function drawAllClipWaveforms(): void {
  const pps = state.pxPerSec;
  shared.els.tracks.querySelectorAll<HTMLElement>('.track-card').forEach((card) => {
    const track = findTrack(card.dataset.trackId);
    if (!track) return;
    card.querySelectorAll<HTMLElement>('.clip').forEach((clipEl) => {
      const clip = track.clips.find((c) => c.id === clipEl.dataset.clipId);
      const canvas = clipEl.querySelector<HTMLCanvasElement>('canvas.clip-wave');
      if (!clip || !canvas) return;
      const cached = audioCache.get(clip.audioId);
      if (!cached) return;
      drawClipWaveform(canvas, {
        peaks: cached.peaks,
        sourceStart: clip.sourceStart,
        sourceEnd: clip.sourceEnd,
        cssWidth: Math.max(6, clipDuration(clip) * pps),
        cssHeight: 46,
        color: 'rgba(87,255,198,0.95)',
      });
    });
  });
}


void boot();
