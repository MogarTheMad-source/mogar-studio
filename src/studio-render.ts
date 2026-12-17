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

import { P, audioCache, buffersMap, engine, findClip, findTrack, handleStorageError, isRecorderLocked, markChanged, pushHistory, renderArrangement, shared, snapshot, state, syncLoopAfterEdit, updateHistoryButtons, updateProjectHeader, updateSaveBadge } from './main';
import { applyTabUI } from './studio-edit';

export function renderAll(): void {
  if (!state.loaded) return;
  updateProjectHeader();
  updateSaveBadge();
  applyTabUI();
  renderArrangement();
}

export function handleEngineChange(): void {
  if (state.loaded) syncEngineUI();
}

// ------------------------------------------------------------- selection UI

export function updateSelectionUI(): void {
  if (!state.loaded) return;
  shared.els.tracks.querySelectorAll<HTMLElement>('.track-card').forEach((card) => {
    card.classList.toggle('track-selected', card.dataset.trackId === state.selectedTrackId);
  });
  shared.els.tracks.querySelectorAll<HTMLElement>('.trim-handle').forEach((h) => h.remove());
  shared.els.tracks.querySelectorAll<HTMLElement>('.clip').forEach((clipEl) => {
    const isSelected =
      !!state.selectedClip &&
      clipEl.dataset.clipId === state.selectedClip.clipId &&
      clipEl.closest<HTMLElement>('.track-card')?.dataset.trackId === state.selectedClip.trackId;
    clipEl.classList.toggle('selected', isSelected);
    clipEl.classList.toggle('clip-tight', isSelected && clipEl.offsetWidth < 150);
    clipEl.classList.toggle('clip-narrow', isSelected && clipEl.offsetWidth < 84);
    if (!isSelected) return;
    const left = document.createElement('div');
    left.className = 'trim-handle trim-left';
    left.dataset.handle = 'left';
    left.setAttribute('aria-hidden', 'true');
    left.title = 'Drag to trim the beginning';
    left.innerHTML = '<span></span>';
    const right = document.createElement('div');
    right.className = 'trim-handle trim-right';
    right.dataset.handle = 'right';
    right.setAttribute('aria-hidden', 'true');
    right.title = 'Drag to trim the end';
    right.innerHTML = '<span></span>';
    clipEl.append(left, right);
  });
}

export function canSplitClipAt(clip: Clip, pos: number): boolean {
  return pos > clip.start + MIN_CLIP_SECONDS - 0.0001 && pos < clipEnd(clip) - MIN_CLIP_SECONDS + 0.0001;
}

export function renderEditStrip(): void {
  let html = '';
  const sel = state.selectedClip ? findClip(state.selectedClip.trackId, state.selectedClip.clipId) : null;
  if (sel) {
    const { track, clip } = sel;
    const pos = engine.getPosition();
    const splitOk = canSplitClipAt(clip, pos);
    const loop = engine.getLoop();
    const loopOn = loop.enabled && loop.clipId === clip.id;
    html = `<button type="button" class="edit-close" data-edit="deselect" aria-label="Finish editing this clip" title="Deselect clip">${icon('x', 18)}</button>
      <div class="edit-meta"><span class="edit-name">${esc(track.name)} · ${esc(clip.name)}</span><span class="edit-time">${formatTime(clip.start, true)}–${formatTime(clipEnd(clip), true)}</span></div>
      <button type="button" class="chip ${state.scissorMode ? 'chip-on' : ''}" data-edit="scissor" aria-pressed="${state.scissorMode}" title="Tap a clip to cut it at that point" ${isRecorderLocked() ? 'disabled' : ''}>${icon('scissor', 16)}<span>Scissor</span></button>
      <button type="button" class="chip" data-edit="split" title="Split at the playhead" ${splitOk && !isRecorderLocked() ? '' : 'disabled'}>${icon('split', 16)}<span>Split</span></button>
      <button type="button" class="chip" data-edit="copy" title="Copy this clip" ${isRecorderLocked() ? 'disabled' : ''}>${icon('copy', 16)}<span>Copy</span></button>
      <button type="button" class="chip" data-edit="paste" title="Paste at the playhead" ${state.clipboard && !isRecorderLocked() ? '' : 'disabled'}>${icon('paste', 16)}<span>Paste</span></button>
      <button type="button" class="chip" data-edit="duplicate" title="Duplicate this clip right after itself" ${isRecorderLocked() ? 'disabled' : ''}>${icon('duplicate', 16)}<span>Duplicate</span></button>
      <button type="button" class="chip ${loopOn ? 'chip-loop' : ''}" data-edit="loop" aria-pressed="${loopOn}" title="Loop this clip" ${isRecorderLocked() ? 'disabled' : ''}>${icon('loop', 16)}<span>${loopOn ? 'Looping' : 'Loop'}</span></button>
      <button type="button" class="chip chip-danger" data-edit="delete" title="Delete this clip (undo is available)" ${isRecorderLocked() ? 'disabled' : ''}>${icon('trash', 16)}<span>Delete</span></button>`;
  }
  setHTMLIfChanged(shared.els.editStrip, html);
  shared.els.editStrip.hidden = !html;
  shared.els.dock.classList.toggle('has-edit', !!html);
}

export function renderArrStatus(): void {
  const parts: string[] = [];
  if (state.scissorMode) {
    parts.push(`<div class="mode-banner mode-scissor">${icon('scissor', 16)}<span><strong>Scissor on.</strong> Tap a clip where you want to cut it.</span><button type="button" class="chip-btn" data-global="cancel-scissor">Cancel</button></div>`);
  }
  const loop = engine.getLoop();
  if (loop.enabled) {
    parts.push(`<div class="mode-banner mode-loop">${icon('loop', 16)}<span><strong>Loop:</strong> ${formatTime(loop.start, true)} – ${formatTime(loop.end, true)}</span><button type="button" class="chip-btn" data-global="loop-off">Loop off</button></div>`);
  }
  if (state.clipboard && !state.selectedClip) {
    parts.push(`<button type="button" class="arr-paste" data-global="paste">${icon('paste', 15)} Paste at playhead</button>`);
  }
  const html = parts.join('');
  setHTMLIfChanged(shared.els.arrStatus, html);
  shared.els.arrStatus.classList.toggle('empty', parts.length === 0);
}

function updateLoopOverlays(): void {
  const loop = engine.getLoop();
  const show = loop.enabled;
  const left = loop.start * state.pxPerSec;
  const width = Math.max(2, (loop.end - loop.start) * state.pxPerSec);
  shared.els.tracks.querySelectorAll<HTMLElement>('.loop-overlay').forEach((el) => {
    el.hidden = !show;
    if (show) {
      el.style.left = `${left}px`;
      el.style.width = `${width}px`;
    }
  });
}

// -------------------------------------------------------------- engine UI

function updateTransportButtons(): void {
  const st: EngineState = engine.state;
  const pm = engine.pausedMode;
  const recActive = st === 'recording' || (st === 'paused' && pm === 'recording');
  const paused = st === 'paused';
  const wantIcon = st === 'playing' || st === 'recording' ? 'pause' : 'play';
  if (shared.els.btnPlay.dataset.icon !== wantIcon) {
    shared.els.btnPlay.dataset.icon = wantIcon;
    shared.els.btnPlay.innerHTML = icon(wantIcon, 24);
  }
  const playLabel =
    st === 'recording'
      ? 'Pause recording'
      : st === 'paused' && pm === 'recording'
        ? 'Resume recording'
        : st === 'playing'
          ? 'Pause'
          : paused
            ? 'Resume'
            : 'Play';
  shared.els.btnPlay.setAttribute('aria-label', playLabel);
  shared.els.btnPlay.title = playLabel;
  shared.els.btnPlay.disabled = st === 'starting' || st === 'finalizing';
  shared.els.btnPlay.classList.toggle('is-pause', st === 'playing' || st === 'recording');

  shared.els.btnRecord.classList.toggle('recording', recActive || st === 'starting');
  shared.els.btnRecord.classList.toggle('starting', st === 'starting');
  shared.els.btnRecord.disabled = st === 'starting' || st === 'finalizing';
  const recLabel = recActive ? 'Finish this take' : 'Record';
  shared.els.btnRecord.setAttribute('aria-label', recActive ? 'Stop recording and save take' : 'Record');
  shared.els.btnRecord.title = recLabel;

  shared.els.btnStop.disabled = st === 'stopped' || st === 'finalizing';
  const lockSkip = st === 'recording' || st === 'starting' || st === 'finalizing' || st === 'paused';
  shared.els.btnRewind.disabled = lockSkip;
  shared.els.btnForward.disabled = lockSkip;
  setTextIfChanged(shared.els.projectKicker, recActive ? 'NOW RECORDING' : 'CURRENT SONG');
  shared.els.projectKicker.classList.toggle('live', recActive);
  shared.els.dock.dataset.state = st;
  shared.els.dock.classList.toggle('is-recording', recActive);
  shared.els.dock.classList.toggle('is-paused', st === 'paused');
  shared.els.dock.classList.toggle('is-playing', st === 'playing');
}

export function updateTrackQuickStates(): void {
  const recLocked = isRecorderLocked();
  const auditionId = engine.getAuditionTrackId();
  shared.els.tracks.querySelectorAll<HTMLElement>('.track-card').forEach((card) => {
    const track = findTrack(card.dataset.trackId);
    if (!track) return;
    const armed = state.armedTrackId === track.id;
    card.classList.toggle('track-armed', armed);
    card.classList.toggle('track-selected', state.selectedTrackId === track.id);

    const arm = card.querySelector<HTMLButtonElement>('[data-action="arm"]');
    if (arm) {
      arm.classList.toggle('armed', armed);
      arm.setAttribute('aria-pressed', String(armed));
      arm.disabled = recLocked;
      const label = arm.querySelector<HTMLElement>('.q-label');
      if (label) setTextIfChanged(label, armed ? 'ARMED' : 'REC');
    }
    const mute = card.querySelector<HTMLButtonElement>('[data-action="mute"]');
    if (mute) {
      mute.classList.toggle('active', track.mute);
      mute.setAttribute('aria-pressed', String(track.mute));
    }
    const solo = card.querySelector<HTMLButtonElement>('[data-action="solo"]');
    if (solo) {
      solo.classList.toggle('active', track.solo);
      solo.setAttribute('aria-pressed', String(track.solo));
    }
    const hear = card.querySelector<HTMLButtonElement>('[data-action="audition"]');
    if (hear) {
      const on = auditionId === track.id;
      hear.classList.toggle('active', on);
      hear.setAttribute('aria-pressed', String(on));
      hear.disabled = recLocked;
    }
    const del = card.querySelector<HTMLButtonElement>('[data-action="delete-track"]');
    if (del) del.disabled = recLocked;
    const ren = card.querySelector<HTMLButtonElement>('[data-action="rename-track"]');
    if (ren) ren.disabled = recLocked;
  });
}

export function syncEngineUI(): void {
  if (!state.loaded) return;
  updateTransportButtons();
  updateTrackQuickStates();
  updateHistoryButtons();
  updateLoopOverlays();
  renderEditStrip();
  renderArrStatus();
}

// ------------------------------------------------------------- record take

/** Scroll just enough to keep an element clear of the fixed dock. */
function scrollAboveDock(el: HTMLElement | null): void {
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const dockTop = shared.els.dock.getBoundingClientRect().top;
  const margin = 12;
  let delta = 0;
  if (rect.bottom > dockTop - margin) delta = rect.bottom - (dockTop - margin);
  else if (rect.top < margin) delta = rect.top - margin;
  if (Math.abs(delta) > 1) window.scrollBy({ top: delta, behavior: 'smooth' });
}

export async function handleTakeReady(take: TakeResult): Promise<void> {
  const track = findTrack(take.trackId);
  if (!track || !state.project) {
    toast('The armed track was removed, so this take could not be placed on the timeline.', 'error');
    return;
  }
  const channels = take.channels;
  const length = channels[0]?.length ?? 0;
  if (channels.length === 0 || length === 0) return;
  const ctx = engine.getContext();
  const buffer = ctx.createBuffer(channels.length, length, take.sampleRate);
  for (let ch = 0; ch < channels.length; ch++) {
    buffer.copyToChannel(channels[ch] as Float32Array<ArrayBuffer>, ch);
  }
  const peaks = computePeaks(channels, take.sampleRate);
  const blob = encodeWav(channels, take.sampleRate);
  const audioId = uid('aud');
  const record: AudioRecord = {
    id: audioId,
    projectId: P().id,
    blob,
    mime: 'audio/wav',
    duration: take.duration,
    sampleRate: take.sampleRate,
    channels: channels.length,
    peaks,
    createdAt: Date.now(),
  };
  const before = snapshot();
  let savedAudio = true;
  try {
    await putAudioRecord(record);
  } catch (err) {
    savedAudio = false;
    shared.memoryOnlyAudio = true;
    handleStorageError(err, 'The take is still in memory, but it could not be saved to device storage. Export the song now to keep the take, or free space and reload.');
  }
  audioCache.set(audioId, { record, buffer, peaks });
  buffersMap.set(audioId, buffer);
  engine.addAudioBuffer(audioId, buffer);

  const clipName = nextClipName(track);
  const clip: Clip = {
    id: uid('clp'),
    audioId,
    name: clipName,
    start: Math.max(0, take.start),
    sourceStart: 0,
    sourceEnd: take.duration,
  };
  track.clips.push(clip);
  state.selectedTrackId = track.id;
  state.selectedClip = { trackId: track.id, clipId: clip.id };
  state.armedTrackId = track.id;
  state.scissorMode = false;
  pushHistory(before);
  markChanged();
  renderArrangement();
  // Bring the new take into view above the edit bar and transport.
  requestAnimationFrame(() => {
    scrollAboveDock(shared.els.tracks.querySelector<HTMLElement>('.clip.selected'));
  });

  if (take.interrupted) {
    toast(take.note ?? 'The microphone stopped. Your take was saved.', 'warn', 6500);
  } else {
    toast(`${clipName} saved on ${track.name}.` + (savedAudio ? '' : ' It is in memory only.'), savedAudio ? 'success' : 'error', savedAudio ? 2600 : 8000);
  }
}

// -------------------------------------------------------------- track actions

export function guardEdit(): boolean {
  if (isRecorderLocked() || engine.state === 'finalizing') {
    toast('Stop recording before editing.', 'warn');
    return false;
  }
  return true;
}

export function handleArmClick(trackId: string): void {
  if (!guardEdit()) return;
  const track = findTrack(trackId);
  if (!track) return;
  state.armedTrackId = state.armedTrackId === trackId ? null : trackId;
  state.selectedTrackId = trackId;
  syncEngineUI();
}

export function handleMuteClick(trackId: string): void {
  if (!guardEdit()) return;
  const track = findTrack(trackId);
  if (!track) return;
  const before = snapshot();
  track.mute = !track.mute;
  pushHistory(before);
  engine.updateTrack(track);
  markChanged();
  updateTrackQuickStates();
}

export function handleSoloClick(trackId: string): void {
  if (!guardEdit()) return;
  const track = findTrack(trackId);
  if (!track) return;
  const before = snapshot();
  track.solo = !track.solo;
  pushHistory(before);
  engine.updateTrack(track);
  markChanged();
  updateTrackQuickStates();
}

export function handleAuditionClick(trackId: string): void {
  if (engine.isBusyRecording() || engine.state === 'finalizing') {
    toast('Stop recording before listening to a track.', 'warn');
    return;
  }
  state.selectedTrackId = trackId;
  void engine.audition(trackId);
}

export function handleMixToggle(trackId: string): void {
  if (!guardEdit()) return;
  if (state.openMix.has(trackId)) state.openMix.delete(trackId);
  else state.openMix.add(trackId);
  renderArrangement();
}

export function handleResetFx(trackId: string): void {
  if (!guardEdit()) return;
  const track = findTrack(trackId);
  if (!track) return;
  const before = snapshot();
  track.pan = 0;
  track.gain = 0;
  track.eqLow = 0;
  track.eqMid = 0;
  track.eqHigh = 0;
  track.reverb = 0;
  track.delay = 0;
  track.distortion = 0;
  pushHistory(before);
  engine.updateTrack(track);
  markChanged();
  renderArrangement();
  toast('Pan, gain and effects reset to flat. Volume is unchanged.', 'info', 2600);
}

export async function handleRenameTrack(trackId: string): Promise<void> {
  if (!guardEdit()) return;
  const track = findTrack(trackId);
  if (!track) return;
  const current = track.name;
  const next = await promptText({
    title: 'Rename Track',
    label: 'Track name',
    initial: current,
    confirmLabel: 'Save name',
    maxLength: 40,
  });
  if (!next) return;
  const clean = next.trim().slice(0, 40);
  const target = findTrack(trackId);
  if (!clean || !target || clean === target.name) return;
  const before = snapshot();
  target.name = clean;
  pushHistory(before);
  markChanged();
  renderArrangement();
}

export async function handleDeleteTrack(trackId: string): Promise<void> {
  if (!guardEdit()) return;
  const track = findTrack(trackId);
  if (!track) return;
  const clipCount = track.clips.length;
  const ok = await confirmDialog({
    title: 'Delete this track?',
    message: `“${track.name}”${clipCount ? ` and its ${clipCount} clip${clipCount === 1 ? '' : 's'}` : ''} will be removed from the song. Tap Undo to bring the track back.`,
    confirmLabel: 'Delete track',
  });
  if (!ok) return;
  if (isRecorderLocked()) {
    toast('Stop recording before deleting a track.', 'warn');
    return;
  }
  const idx = P().tracks.findIndex((t) => t.id === trackId);
  if (idx === -1) return;
  engine.stopPlaybackIfNeeded();
  const before = snapshot();
  P().tracks.splice(idx, 1);
  if (state.armedTrackId === trackId) {
    state.armedTrackId = P().tracks[Math.min(idx, P().tracks.length - 1)]?.id ?? null;
  }
  if (state.selectedTrackId === trackId) state.selectedTrackId = state.armedTrackId ?? P().tracks[0]?.id ?? null;
  state.openMix.delete(trackId);
  if (state.selectedClip?.trackId === trackId) {
    state.selectedClip = null;
    state.scissorMode = false;
  }
  engine.setTracks(P().tracks);
  syncLoopAfterEdit();
  pushHistory(before);
  markChanged();
  renderAll();
  toast('Track deleted. Tap Undo to restore it.', 'info', 3600);
}

function handleAddTrack(type: TrackType, name: string): void {
  if (!guardEdit()) return;
  const before = snapshot();
  const track = createTrack(type, name);
  P().tracks.push(track);
  state.selectedTrackId = track.id;
  state.armedTrackId = track.id;
  engine.setTracks(P().tracks);
  pushHistory(before);
  markChanged();
  renderAll();
  toast(`${track.name} added and armed. Press the record button to record.`, 'success', 3600);
  requestAnimationFrame(() => {
    const card = shared.els.tracks.querySelector<HTMLElement>(`.track-card[data-track-id="${track.id}"]`);
    scrollAboveDock(card);
  });
}

export function openAddTrackFlow(): void {
  if (!guardEdit()) return;
  openAddTrackModal(P(), handleAddTrack);
}

// -------------------------------------------------------------- mix sliders

function refreshMixButton(card: HTMLElement, track: Track): void {
  const btn = card.querySelector<HTMLElement>('.mix-btn');
  if (!btn) return;
  let dot = btn.querySelector<HTMLElement>('.fx-dot');
  if (hasAnyFx(track)) {
    if (!dot) {
      dot = document.createElement('i');
      dot.className = 'fx-dot';
      dot.title = 'Effects are on';
      btn.appendChild(dot);
    }
  } else {
    dot?.remove();
  }
}

export function onRangeInput(input: HTMLInputElement): void {
  const card = input.closest<HTMLElement>('.track-card');
  const track = findTrack(card?.dataset.trackId);
  if (!card || !track) return;
  const key = input.dataset.param as ParamKey;
  const cfg = PARAMS[key];
  if (!cfg) return;
  const snapKey = `${track.id}:${key}`;
  if (!state.rangeSnapshots.has(snapKey)) state.rangeSnapshots.set(snapKey, snapshot());
  const value = storeValueFor(key, Number(input.value));
  track[key] = value;
  const pct = clamp(((Number(input.value) - cfg.min) / (cfg.max - cfg.min)) * 100, 0, 100);
  input.style.setProperty('--fill', `${pct.toFixed(1)}%`);
  const output = card.querySelector<HTMLElement>(`[data-output="${key}"]`);
  if (output) setTextIfChanged(output, paramDisplay(key, value));
  engine.updateTrack(track);
  refreshMixButton(card, track);
  markChanged();
}

export function onRangeChange(input: HTMLInputElement): void {
  const card = input.closest<HTMLElement>('.track-card');
  const track = findTrack(card?.dataset.trackId);
  if (!track) return;
  const key = input.dataset.param as ParamKey;
  const snapKey = `${track.id}:${key}`;
  const before = state.rangeSnapshots.get(snapKey);
  if (before) {
    state.rangeSnapshots.delete(snapKey);
    pushHistory(before);
  }
}

// -------------------------------------------------------------- clip editing
