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

import { P, StudioTab, allScrollers, applyScroll, audioCache, buffersMap, createAndOpenProject, engine, findClip, findTrack, flushSave, handleStorageError, isRecorderLocked, loadProjectIntoStudio, markChanged, openProjectById, pushHistory, renderArrangement, saveInFlight, saveNow, shared, snapshot, state, switchToProject, syncLoopAfterEdit, updateProjectHeader } from './main';
import { canSplitClipAt, guardEdit, renderArrStatus, renderEditStrip, syncEngineUI, updateSelectionUI, updateTrackQuickStates } from './studio-render';

export function clearSelection(): void {
  state.selectedClip = null;
  state.scissorMode = false;
  updateSelectionUI();
  syncEngineUI();
}

export function selectClip(trackId: string, clipId: string): void {
  if (!findClip(trackId, clipId)) return;
  state.selectedTrackId = trackId;
  state.selectedClip = { trackId, clipId };
  updateSelectionUI();
  updateTrackQuickStates();
  renderEditStrip();
  renderArrStatus();
}

export function copySelectedClip(): void {
  const sel = state.selectedClip ? findClip(state.selectedClip.trackId, state.selectedClip.clipId) : null;
  if (!sel) {
    toast('Select a clip to copy.', 'info');
    return;
  }
  if (!audioCache.has(sel.clip.audioId)) {
    toast('This clip is missing its recording, so there is nothing to copy.', 'warn');
    return;
  }
  state.clipboard = clone(sel.clip);
  syncEngineUI();
  toast(`${sel.clip.name} copied. Select a track, move the playhead, then paste.`, 'info', 3000);
}

export function pasteClipAtPlayhead(): void {
  if (!guardEdit()) return;
  const clip = state.clipboard;
  if (!clip) {
    toast('Copy a clip first.', 'info');
    return;
  }
  const track = findTrack(state.selectedTrackId) ?? findTrack(state.armedTrackId) ?? P().tracks[0];
  if (!track) {
    toast('Add a track before pasting.', 'warn');
    return;
  }
  if (!audioCache.has(clip.audioId)) {
    toast('The copied clip is missing its recording, so it cannot be pasted.', 'warn');
    return;
  }
  const pos = Math.max(0, engine.getPosition());
  engine.stopPlaybackIfNeeded();
  const before = snapshot();
  const pasted: Clip = {
    id: uid('clp'),
    audioId: clip.audioId,
    name: clip.name,
    start: pos,
    sourceStart: clip.sourceStart,
    sourceEnd: clip.sourceEnd,
  };
  track.clips.push(pasted);
  state.selectedTrackId = track.id;
  state.selectedClip = { trackId: track.id, clipId: pasted.id };
  state.scissorMode = false;
  pushHistory(before);
  markChanged();
  renderArrangement();
  toast(`Pasted on ${track.name} at ${formatTime(pasted.start, true)}.`, 'info', 2400);
}

export function duplicateSelectedClip(): void {
  if (!guardEdit()) return;
  const sel = state.selectedClip ? findClip(state.selectedClip.trackId, state.selectedClip.clipId) : null;
  if (!sel) {
    toast('Select a clip to duplicate.', 'info');
    return;
  }
  if (!audioCache.has(sel.clip.audioId)) {
    toast('This clip is missing its recording, so it cannot be duplicated.', 'warn');
    return;
  }
  engine.stopPlaybackIfNeeded();
  const before = snapshot();
  const copy: Clip = {
    id: uid('clp'),
    audioId: sel.clip.audioId,
    name: `${sel.clip.name} copy`.slice(0, 44),
    start: clipEnd(sel.clip),
    sourceStart: sel.clip.sourceStart,
    sourceEnd: sel.clip.sourceEnd,
  };
  sel.track.clips.push(copy);
  state.selectedClip = { trackId: sel.track.id, clipId: copy.id };
  state.scissorMode = false;
  pushHistory(before);
  markChanged();
  renderArrangement();
  toast(`Duplicated ${sel.clip.name}.`, 'info', 2200);
}

export function deleteSelectedClip(): void {
  if (!guardEdit()) return;
  const sel = state.selectedClip ? findClip(state.selectedClip.trackId, state.selectedClip.clipId) : null;
  if (!sel) return;
  engine.stopPlaybackIfNeeded();
  const before = snapshot();
  const idx = sel.track.clips.findIndex((c) => c.id === sel.clip.id);
  if (idx === -1) return;
  sel.track.clips.splice(idx, 1);
  const loop = engine.getLoop();
  const keepLoop = loop.enabled && loop.clipId !== sel.clip.id;
  state.selectedClip = null;
  state.scissorMode = false;
  pushHistory(before);
  if (loop.enabled && loop.clipId === sel.clip.id) engine.disableLoop();
  else syncLoopAfterEdit();
  void keepLoop;
  markChanged();
  renderArrangement();
  toast('Clip deleted. Tap Undo to bring it back.', 'info', 2800);
}

/** Splits a clip at an exact timeline position and selects the left piece. */
function splitClipCore(track: Track, clip: Clip, pos: number): Clip | null {
  if (!canSplitClipAt(clip, pos)) return null;
  const offset = pos - clip.start;
  const right: Clip = {
    id: uid('clp'),
    audioId: clip.audioId,
    name: clip.name,
    start: pos,
    sourceStart: clip.sourceStart + offset,
    sourceEnd: clip.sourceEnd,
  };
  clip.sourceEnd = clip.sourceStart + offset;
  track.clips.push(right);
  return right;
}

export function splitSelectedAtPlayhead(): void {
  if (!guardEdit()) return;
  const sel = state.selectedClip ? findClip(state.selectedClip.trackId, state.selectedClip.clipId) : null;
  if (!sel) {
    toast('Select a clip first, then move the playhead inside it.', 'info');
    return;
  }
  const pos = engine.getPosition();
  if (!canSplitClipAt(sel.clip, pos)) {
    toast('Move the playhead inside the clip, away from its edges, to split it.', 'warn');
    return;
  }
  engine.stopPlaybackIfNeeded();
  const before = snapshot();
  const wasLooped = engine.getLoop().clipId === sel.clip.id;
  splitClipCore(sel.track, sel.clip, pos);
  if (wasLooped) engine.disableLoop();
  state.selectedTrackId = sel.track.id;
  state.selectedClip = { trackId: sel.track.id, clipId: sel.clip.id };
  state.scissorMode = false;
  pushHistory(before);
  markChanged();
  renderArrangement();
  toast(`Split at ${formatTime(pos, true)}. Tap either piece to select it.`, 'info', 2800);
}

export function cutClipAt(trackId: string, clipId: string, time: number): void {
  if (!guardEdit()) return;
  const sel = findClip(trackId, clipId);
  if (!sel) return;
  const clip = sel.clip;
  if (time <= clip.start + MIN_CLIP_SECONDS || time >= clipEnd(clip) - MIN_CLIP_SECONDS) {
    toast('Tap inside the clip, away from its edges, to cut it.', 'warn');
    return;
  }
  engine.stopPlaybackIfNeeded();
  const before = snapshot();
  const wasLooped = engine.getLoop().clipId === clip.id;
  splitClipCore(sel.track, clip, time);
  if (wasLooped) engine.disableLoop();
  state.selectedTrackId = trackId;
  state.selectedClip = { trackId, clipId: clip.id };
  state.scissorMode = false;
  pushHistory(before);
  markChanged();
  renderArrangement();
  toast(`Cut at ${formatTime(time, true)}. Scissor is off — tap a piece to edit it.`, 'info', 3200);
}

export function toggleScissorMode(): void {
  if (!guardEdit()) return;
  const sel = state.selectedClip ? findClip(state.selectedClip.trackId, state.selectedClip.clipId) : null;
  if (!sel) {
    toast('Select a clip first, then tap Scissor.', 'info');
    return;
  }
  state.scissorMode = !state.scissorMode;
  if (state.scissorMode) engine.stopPlaybackIfNeeded();
  syncEngineUI();
  // The scissor banner already explains how to cut; only confirm turning it off.
  if (!state.scissorMode) toast('Scissor off.', 'info', 1800);
}

export function toggleLoopForSelectedClip(): void {
  if (!guardEdit()) return;
  const sel = state.selectedClip ? findClip(state.selectedClip.trackId, state.selectedClip.clipId) : null;
  if (!sel) {
    toast('Select a clip to loop.', 'info');
    return;
  }
  const clip = sel.clip;
  const loop = engine.getLoop();
  if (loop.enabled && loop.clipId === clip.id) {
    engine.setLoop(false);
    state.scissorMode = false;
    syncEngineUI();
    toast('Loop off.', 'info', 1800);
    return;
  }
  const dur = clipDuration(clip);
  const end = clipEnd(clip);
  if (dur < MIN_CLIP_SECONDS) {
    toast('This clip is too short to loop.', 'warn');
    return;
  }
  engine.stopPlaybackIfNeeded();
  engine.setLoop(true, clip.start, end, clip.id);
  if (engine.playhead < clip.start - 0.001 || engine.playhead >= end - 0.001) engine.seek(clip.start);
  state.scissorMode = false;
  syncEngineUI();
  toast(`Loop set: ${formatTime(clip.start, true)} – ${formatTime(end, true)}. Press Play to repeat it.`, 'info', 3200);
}

// ------------------------------------------------------------- transport flow

export async function onRecordButton(): Promise<void> {
  const st = engine.state;
  if (st === 'starting' || st === 'finalizing') return;
  if (st === 'recording' || (st === 'paused' && engine.pausedMode === 'recording')) {
    engine.stop();
    return;
  }
  const track = findTrack(state.armedTrackId) ?? findTrack(state.selectedTrackId) ?? P().tracks[0];
  if (!track) {
    toast('Add a track first, then press the record button.', 'warn');
    return;
  }
  if (state.tab !== 'record') setTab('record');
  state.armedTrackId = track.id;
  state.selectedTrackId = track.id;
  syncEngineUI();
  engine.setTracks(P().tracks);
  await engine.startRecording(track.id);
  if (engine.state === 'recording') {
    const card = shared.els.tracks.querySelector<HTMLElement>(`.track-card[data-track-id="${track.id}"]`);
    card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

export async function onPlayButton(): Promise<void> {
  const st = engine.state;
  if (st === 'starting' || st === 'finalizing') return;
  try {
    if (st === 'playing' || st === 'recording') {
      await engine.pause();
    } else if (st === 'paused') {
      await engine.resume();
    } else {
      await engine.play();
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : 'Playback could not start.', 'error');
  }
}

export function openExportFlow(): void {
  if (engine.isBusyRecording() || engine.state === 'finalizing') {
    toast('Stop recording before exporting.', 'warn');
    return;
  }
  openExportModal({
    getProject: () => P(),
    getBuffers: () => buffersMap,
    isBusyRecording: () => engine.isBusyRecording(),
    prepareForExport: () => {
      engine.stopPlaybackIfNeeded();
      syncEngineUI();
    },
  });
}

// ---------------------------------------------------------- project actions

async function renameProjectById(id: string, name: string): Promise<boolean> {
  const clean = name.trim().slice(0, 60);
  if (!clean) return false;
  if (engine.isBusyRecording()) {
    toast('Stop recording before renaming songs.', 'warn');
    return false;
  }
  try {
    if (state.project && state.project.id === id && state.loaded) {
      state.project.name = clean;
      markChanged();
      updateProjectHeader();
      await saveNow();
      return state.saveState !== 'error';
    }
    const project = await getProject(id);
    if (!project) return false;
    project.name = clean;
    project.updatedAt = Date.now();
    await putProject(project);
    return true;
  } catch (err) {
    handleStorageError(err);
    return false;
  }
}

async function duplicateProjectById(id: string): Promise<boolean> {
  try {
    if (state.loaded) await flushSave();
    const source = await getProject(id);
    if (!source) return false;
    const now = Date.now();
    const copy: Project = {
      id: uid('prj'),
      name: `${source.name} (copy)`.slice(0, 60),
      createdAt: now,
      updatedAt: now,
      tracks: clone(source.tracks),
    };
    await putProject(copy);
    return true;
  } catch (err) {
    handleStorageError(err);
    return false;
  }
}

async function deleteProjectById(id: string): Promise<boolean> {
  if (engine.isBusyRecording()) {
    toast('Stop recording before deleting songs.', 'warn');
    return false;
  }
  try {
    const isActive = !!state.project && state.project.id === id && state.loaded;
    if (!isActive) {
      await deleteProjectRecord(id);
      await cleanupUnreferencedAudio();
      toast('Song deleted.', 'info');
      return true;
    }
    engine.stopPlaybackIfNeeded();
    engine.setLoop(false);
    engine.stop();
    if (shared.saveTimer !== null) {
      window.clearTimeout(shared.saveTimer);
      shared.saveTimer = null;
    }
    const inflight = saveInFlight;
    state.loaded = false;
    state.project = null;
    if (inflight) {
      try {
        await inflight;
      } catch {
        // Ignore an earlier save error; the song is being deleted.
      }
    }
    await deleteProjectRecord(id);
    await cleanupUnreferencedAudio();
    let projects = await getAllProjects();
    if (projects.length === 0) {
      const fresh = createProject('Untitled Song');
      await putProject(fresh);
      projects = [fresh];
    }
    await switchToProject(projects[0]);
    if (!state.loaded) {
      const fresh = createProject('Untitled Song');
      await putProject(fresh);
      await loadProjectIntoStudio(fresh);
    }
    void cleanupUnreferencedAudio().catch(() => {});
    toast('Song deleted.', 'info');
    return true;
  } catch (err) {
    console.error('Delete failed', err);
    toast('The song could not be deleted from device storage.', 'error');
    return false;
  }
}

function projectsApi(): ProjectsApi {
  return {
    getActiveProjectId: () => (state.loaded && state.project ? state.project.id : null),
    isRecording: () => engine.isBusyRecording(),
    onOpen: (id) => openProjectById(id),
    onNew: (name) => createAndOpenProject(name),
    onRename: (id, name) => renameProjectById(id, name),
    onDuplicate: (id) => duplicateProjectById(id),
    onDelete: (id, _name) => deleteProjectById(id),
  };
}

export async function showProjects(): Promise<void> {
  if (state.project && state.loaded) await flushSave();
  openProjectsModal(projectsApi());
}

// ------------------------------------------------------------------ tabs

export function applyTabUI(): void {
  if (!shared.els) return;
  shared.els.studio.dataset.tab = state.tab;
  shared.els.dock.dataset.tab = state.tab;
  shared.els.arrangement.hidden = state.tab === 'library';
  shared.els.libraryView.hidden = state.tab !== 'library';
  for (const btn of shared.els.tabButtons) {
    const active = btn.dataset.tab === state.tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
}

function ensureLibrary(): void {
  if (shared.libraryMounted) return;
  shared.libraryMounted = true;
  shared.libraryPanel = mountProjectsLibrary(shared.els.libraryView, projectsApi(), {
    onClose: () => {
      // Opening or creating a song from the LIBRARY tab returns to the desk.
      if (state.tab === 'library') setTab('record');
    },
  });
  void shared.libraryPanel.refresh();
}

export function setTab(tab: StudioTab): void {
  if (!state.loaded || state.tab === tab) return;
  state.tab = tab;
  if (tab !== 'record' && state.scissorMode) state.scissorMode = false;
  applyTabUI();
  if (tab === 'library') {
    if (state.selectedClip) {
      state.selectedClip = null;
      updateSelectionUI();
    }
    renderEditStrip();
    renderArrStatus();
    ensureLibrary();
    void flushSave().then(() => shared.libraryPanel?.refresh());
    return;
  }
  renderArrangement();
  if (tab === 'tracks' || tab === 'mixer' || tab === 'effects') window.scrollTo(0, 0);
}

// ---------------------------------------------------------- pointer editing

export function pointerTimeOnLane(laneEl: HTMLElement, clientX: number): number {
  const rect = laneEl.getBoundingClientRect();
  return (clientX - rect.left) / state.pxPerSec;
}

function pointerTimeOnRuler(clientX: number): number {
  const rect = shared.els.rulerTrack.getBoundingClientRect();
  return (clientX - rect.left) / state.pxPerSec;
}

let scrub: { pointerId: number; wasPlaying: boolean } | null = null;

function seekFromRulerPointer(e: PointerEvent): void {
  if (isRecorderLocked() || engine.state === 'finalizing') return;
  const t = clamp(pointerTimeOnRuler(e.clientX), 0, Math.max(0, state.timelineSeconds - 0.02));
  engine.seek(t);
}

export function onRulerPointerDown(e: PointerEvent): void {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (scrub || isRecorderLocked() || engine.state === 'finalizing') return;
  e.preventDefault();
  const wasPlaying = engine.state === 'playing';
  if (wasPlaying) void engine.pause();
  state.isScrubbing = true;
  state.lastManualScrollAt = performance.now();
  scrub = { pointerId: e.pointerId, wasPlaying };
  seekFromRulerPointer(e);
}

export function onScrubMove(e: PointerEvent): void {
  if (!scrub || e.pointerId !== scrub.pointerId) return;
  if (e.cancelable) e.preventDefault();
  seekFromRulerPointer(e);
}

export function onScrubEnd(e: PointerEvent): void {
  if (!scrub || e.pointerId !== scrub.pointerId) return;
  const wasPlaying = scrub.wasPlaying;
  scrub = null;
  state.isScrubbing = false;
  state.lastManualScrollAt = performance.now();
  if (wasPlaying) void engine.play();
  else syncEngineUI();
}

export function handleTimelineScroll(e: Event): void {
  const target = e.target;
  if (!(target instanceof HTMLElement) || !target.classList.contains('timeline-scroll')) return;
  const value = target.scrollLeft;
  if (Math.abs(value - state.scrollLeft) < 0.75) return;
  state.scrollLeft = value;
  state.lastManualScrollAt = performance.now();
  for (const scroller of allScrollers()) {
    if (scroller !== target && Math.abs(scroller.scrollLeft - value) > 0.5) scroller.scrollLeft = value;
  }
}

export function onLaneBackgroundClick(e: MouseEvent): void {
  if (performance.now() < shared.laneClickBlockedUntil) return;
  if (isRecorderLocked() || engine.state === 'finalizing') return;
  const target = e.target as HTMLElement;
  const card = target.closest<HTMLElement>('.track-card');
  const lane = target.closest<HTMLElement>('.lane');
  if (!card || !lane) return;
  const t = clamp(pointerTimeOnLane(lane, e.clientX), 0, Math.max(0, state.timelineSeconds - 0.02));
  const trackId = card.dataset.trackId ?? null;
  if (trackId && state.selectedTrackId !== trackId) {
    state.selectedTrackId = trackId;
    updateSelectionUI();
    updateTrackQuickStates();
  }
  engine.seek(t);
}

export function beginClipGesture(trackId: string, clipId: string, clipEl: HTMLElement, e: PointerEvent): void {
  if (isRecorderLocked() || engine.state === 'finalizing') return;
  const sel = findClip(trackId, clipId);
  if (!sel) return;
  const laneEl = clipEl.closest<HTMLElement>('.lane');
  const laneScroll = clipEl.closest<HTMLElement>('.lane-scroll');
  if (!laneEl || !laneScroll) return;

  const pointerId = e.pointerId;
  const startX = e.clientX;
  const startY = e.clientY;
  const before = snapshot();
  const pps = state.pxPerSec;
  const grabOffset = pointerTimeOnLane(laneEl, startX) - sel.clip.start;
  const origStart = sel.clip.start;
  let dragging = false;
  let changed = false;
  let newStart = origStart;
  let lastX = startX;
  let autoRaf = 0;

  const updatePosition = (clientX: number) => {
    const pointerTime = pointerTimeOnLane(laneEl, clientX);
    newStart = clamp(snap(pointerTime - grabOffset, 0.05), 0, Math.max(0, state.timelineSeconds - 0.2));
    clipEl.style.left = `${newStart * pps}px`;
    changed = Math.abs(newStart - origStart) > 0.001;
  };

  const autoScroll = () => {
    if (!dragging) return;
    const rect = laneScroll.getBoundingClientRect();
    let delta = 0;
    if (lastX < rect.left + 34) delta = -7;
    else if (lastX > rect.right - 34) delta = 7;
    if (delta !== 0) {
      const max = Math.max(0, shared.els.rulerScroll.scrollWidth - shared.els.rulerScroll.clientWidth);
      const next = clamp(state.scrollLeft + delta, 0, max);
      if (next !== state.scrollLeft) {
        applyScroll(next);
        updatePosition(lastX);
      }
    }
    autoRaf = requestAnimationFrame(autoScroll);
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    if (autoRaf) cancelAnimationFrame(autoRaf);
    autoRaf = 0;
    clipEl.classList.remove('dragging');
    shared.laneClickBlockedUntil = performance.now() + 250;
  };

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    lastX = ev.clientX;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!dragging) {
      if (Math.abs(dx) < 6) return;
      if (Math.abs(dy) > Math.abs(dx) * 1.6) return;
      dragging = true;
      selectClip(trackId, clipId);
      clipEl.classList.add('dragging');
      autoRaf = requestAnimationFrame(autoScroll);
    }
    if (ev.cancelable) ev.preventDefault();
    updatePosition(ev.clientX);
  };

  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
    if (!dragging) {
      selectClip(trackId, clipId);
      return;
    }
    if (!changed) {
      clipEl.style.left = `${origStart * pps}px`;
      updateSelectionUI();
      renderEditStrip();
      return;
    }
    const target = findClip(trackId, clipId);
    if (!target) return;
    target.clip.start = newStart;
    pushHistory(before);
    syncLoopAfterEdit();
    markChanged();
    renderArrangement();
  };

  const onCancel = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
    if (dragging) {
      clipEl.style.left = `${origStart * pps}px`;
      updateSelectionUI();
      renderArrangement();
    }
  };

  window.addEventListener('pointermove', onMove, { passive: false });
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
}

