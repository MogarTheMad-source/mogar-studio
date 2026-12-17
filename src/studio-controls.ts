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

import { LS_CURRENT, LS_ZOOM, MAX_ZOOM, MIN_ZOOM, P, StudioTab, applyScroll, audioCache, editRevision, engine, extendTimelineTo, findClip, findTrack, isRecorderLocked, loadProjectIntoStudio, markChanged, pushHistory, readZoom, redo, renderArrangement, saveNow, savedRevision, shared, snapshot, state, syncLoopAfterEdit, undo } from './main';
import { beginClipGesture, clearSelection, copySelectedClip, cutClipAt, deleteSelectedClip, duplicateSelectedClip, handleTimelineScroll, onLaneBackgroundClick, onPlayButton, onRecordButton, onRulerPointerDown, onScrubEnd, onScrubMove, openExportFlow, pasteClipAtPlayhead, pointerTimeOnLane, selectClip, setTab, showProjects, splitSelectedAtPlayhead, toggleLoopForSelectedClip, toggleScissorMode } from './studio-edit';
import { handleArmClick, handleAuditionClick, handleDeleteTrack, handleMixToggle, handleMuteClick, handleRenameTrack, handleResetFx, handleSoloClick, onRangeChange, onRangeInput, openAddTrackFlow, syncEngineUI, updateSelectionUI } from './studio-render';

function beginTrim(trackId: string, clipId: string, side: 'left' | 'right', e: PointerEvent): void {
  if (isRecorderLocked() || engine.state === 'finalizing') return;
  const sel = findClip(trackId, clipId);
  if (!sel) return;
  const clip = sel.clip;
  const clipEl = shared.els.tracks.querySelector<HTMLElement>(`.clip[data-clip-id="${clipId}"]`);
  const laneEl = clipEl?.closest<HTMLElement>('.lane');
  if (!clipEl || !laneEl) return;
  const canvas = clipEl.querySelector<HTMLCanvasElement>('canvas.clip-wave');
  const labelEl = clipEl.querySelector<HTMLElement>('.clip-dur');
  const cached = audioCache.get(clip.audioId);
  if (!cached) {
    toast('This clip is missing its recording, so it cannot be trimmed.', 'warn');
    return;
  }

  const pointerId = e.pointerId;
  const before = snapshot();
  const pps = state.pxPerSec;
  const grabTime = pointerTimeOnLane(laneEl, e.clientX);
  const origStart = clip.start;
  const origSS = clip.sourceStart;
  const origSE = clip.sourceEnd;
  const origEnd = clipEnd(clip);
  const origDur = clipDuration(clip);
  const bufDur = cached.buffer.duration;
  let newStart = origStart;
  let newSS = origSS;
  let newSE = origSE;
  let moved = false;
  let redrawRaf = 0;

  const apply = (clientX: number) => {
    const delta = pointerTimeOnLane(laneEl, clientX) - grabTime;
    if (side === 'left') {
      const minStart = Math.max(0, origStart - origSS);
      const maxStart = origEnd - MIN_CLIP_SECONDS;
      let candidate = clamp(origStart + delta, minStart, Math.max(minStart, maxStart));
      candidate = clamp(snap(candidate, 0.05), minStart, Math.max(minStart, maxStart));
      newStart = candidate;
      newSS = origSS + (newStart - origStart);
      newSE = origSE;
    } else {
      const minEnd = origStart + MIN_CLIP_SECONDS;
      const maxEnd = Math.max(minEnd, origStart + Math.max(MIN_CLIP_SECONDS, bufDur - origSS));
      let candidate = clamp(origEnd + delta, minEnd, maxEnd);
      candidate = clamp(snap(candidate, 0.05), minEnd, maxEnd);
      newStart = origStart;
      newSS = origSS;
      newSE = origSS + (candidate - origStart);
    }
    const dur = Math.max(MIN_CLIP_SECONDS - 0.0001, newSE - newSS);
    clipEl.style.left = `${newStart * pps}px`;
    clipEl.style.width = `${Math.max(6, dur * pps)}px`;
    if (labelEl) setTextIfChanged(labelEl, formatTime(dur, true));
    moved = Math.abs(newStart - origStart) > 0.001 || Math.abs(newSS - origSS) > 0.001 || Math.abs(newSE - origSE) > 0.001;
    if (redrawRaf) return;
    redrawRaf = requestAnimationFrame(() => {
      redrawRaf = 0;
      if (canvas) {
        drawClipWaveform(canvas, {
          peaks: cached.peaks,
          sourceStart: newSS,
          sourceEnd: newSE,
          cssWidth: Math.max(6, (newSE - newSS) * pps),
          cssHeight: 46,
          color: 'rgba(255,238,226,0.94)',
        });
      }
    });
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    if (redrawRaf) cancelAnimationFrame(redrawRaf);
    shared.laneClickBlockedUntil = performance.now() + 250;
  };

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (ev.cancelable) ev.preventDefault();
    apply(ev.clientX);
  };

  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
    if (!moved) {
      updateSelectionUI();
      return;
    }
    const target = findClip(trackId, clipId);
    if (!target) return;
    const dur = newSE - newSS;
    if (dur < MIN_CLIP_SECONDS - 0.0001) {
      renderArrangement();
      return;
    }
    target.clip.start = newStart;
    target.clip.sourceStart = newSS;
    target.clip.sourceEnd = newSE;
    pushHistory(before);
    syncLoopAfterEdit();
    markChanged();
    renderArrangement();
  };

  const onCancel = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
    renderArrangement();
  };

  void origDur;
  window.addEventListener('pointermove', onMove, { passive: false });
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
}

function onTracksPointerDown(e: PointerEvent): void {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const target = e.target as HTMLElement;
  const card = target.closest<HTMLElement>('.track-card');
  if (!card) return;
  const trackId = card.dataset.trackId;
  const clipEl = target.closest<HTMLElement>('.clip');
  if (!trackId || !clipEl) return;
  const clipId = clipEl.dataset.clipId;
  if (!clipId) return;

  if (state.scissorMode) {
    const lane = clipEl.closest<HTMLElement>('.lane');
    if (!lane) return;
    e.preventDefault();
    shared.laneClickBlockedUntil = performance.now() + 350;
    cutClipAt(trackId, clipId, pointerTimeOnLane(lane, e.clientX));
    return;
  }

  const handleEl = target.closest<HTMLElement>('.trim-handle');
  if (handleEl && clipEl.classList.contains('selected')) {
    const side = handleEl.dataset.handle;
    if (side === 'left' || side === 'right') {
      e.preventDefault();
      e.stopPropagation();
      shared.laneClickBlockedUntil = performance.now() + 350;
      beginTrim(trackId, clipId, side, e);
      return;
    }
  }
  beginClipGesture(trackId, clipId, clipEl, e);
}

function onTracksClick(e: MouseEvent): void {
  const target = e.target as HTMLElement;
  const actionEl = target.closest<HTMLElement>('[data-action]');
  if (actionEl) {
    const card = actionEl.closest<HTMLElement>('.track-card');
    const trackId = card?.dataset.trackId;
    if (!trackId) return;
    const action = actionEl.dataset.action;
    if (action === 'arm') handleArmClick(trackId);
    else if (action === 'mute') handleMuteClick(trackId);
    else if (action === 'solo') handleSoloClick(trackId);
    else if (action === 'audition') handleAuditionClick(trackId);
    else if (action === 'toggle-mix') handleMixToggle(trackId);
    else if (action === 'reset-fx') handleResetFx(trackId);
    else if (action === 'rename-track') void handleRenameTrack(trackId);
    else if (action === 'delete-track') void handleDeleteTrack(trackId);
    return;
  }
  if (target.closest('.clip')) return;
  if (target.closest('.lane')) onLaneBackgroundClick(e);
}

function onTracksKeyDown(e: KeyboardEvent): void {
  const target = e.target as HTMLElement;
  const clipEl = target.closest<HTMLElement>('.clip');
  if (!clipEl) return;
  if (e.key === 'Enter' || e.key === ' ') {
    const card = clipEl.closest<HTMLElement>('.track-card');
    const clipId = clipEl.dataset.clipId;
    if (card?.dataset.trackId && clipId) {
      e.preventDefault();
      e.stopPropagation();
      selectClip(card.dataset.trackId, clipId);
    }
  }
}

// ---------------------------------------------------------- zoom & playback UI

function zoomTo(next: number, keepCentre = true): void {
  if (!state.loaded) return;
  const scroller = shared.els.rulerScroll;
  const viewW = scroller.clientWidth || 360;
  const centreTime = (state.scrollLeft + viewW / 2) / state.pxPerSec;
  state.pxPerSec = clamp(next, MIN_ZOOM, MAX_ZOOM);
  try {
    localStorage.setItem(LS_ZOOM, String(state.pxPerSec));
  } catch {
    // Zoom preference is optional.
  }
  renderArrangement();
  if (keepCentre) {
    const target = centreTime * state.pxPerSec - viewW / 2;
    const max = Math.max(0, scroller.scrollWidth - viewW);
    applyScroll(clamp(target, 0, max));
  }
}

function zoomFit(): void {
  if (!state.loaded) return;
  const viewW = shared.els.rulerScroll.clientWidth || 360;
  const end = projectEnd(P());
  const span = Math.max(10, Math.ceil((end + 8) / 10) * 10);
  state.pxPerSec = clamp((viewW - 2) / span, MIN_ZOOM, MAX_ZOOM);
  try {
    localStorage.setItem(LS_ZOOM, String(state.pxPerSec));
  } catch {
    // Zoom preference is optional.
  }
  state.scrollLeft = 0;
  renderArrangement();
}

function updatePlayheadUI(pos: number): void {
  const px = pos * state.pxPerSec;
  shared.els.tracks.querySelectorAll<HTMLElement>('.playhead').forEach((el) => {
    el.style.transform = `translate3d(${px}px,0,0)`;
  });
  const rp = shared.els.rulerTrack.querySelector<HTMLElement>('.ruler-playhead');
  if (rp) rp.style.transform = `translate3d(${px}px,0,0)`;
}

function updateLiveRecordingUI(pos: number): void {
  const st = engine.state;
  const recActive = st === 'recording' || (st === 'paused' && engine.pausedMode === 'recording');
  const recTrack = recActive ? engine.getRecordTrackId() : null;
  const start = engine.getRecordStart();
  const end = recActive ? (st === 'paused' ? engine.playhead : pos) : 0;
  const pps = state.pxPerSec;
  shared.els.tracks.querySelectorAll<HTMLElement>('.live-rec').forEach((el) => {
    const card = el.closest<HTMLElement>('.track-card');
    const trackId = card?.dataset.trackId;
    const show = recActive && !!recTrack && trackId === recTrack;
    if (el.hidden === show) el.hidden = !show;
    const hint = card?.querySelector<HTMLElement>('.lane-empty');
    if (hint && (hint.style.visibility === 'hidden') !== show) hint.style.visibility = show ? 'hidden' : '';
    if (!show) return;
    el.style.left = `${start * pps}px`;
    el.style.width = `${Math.max(2, (end - start) * pps)}px`;
  });
}

let lastMeterLit = -1;

function updateTransportLive(pos: number): void {
  const st = engine.state;
  const pm = engine.pausedMode;
  setTextIfChanged(shared.els.posTime, formatTime(pos, true));
  setTextIfChanged(shared.els.totalTime, `/ ${formatTime(projectEnd(P()))}`);

  let kind = 'idle';
  let text = '';
  if (st === 'starting') {
    kind = 'starting';
    text = 'Waiting for microphone…';
  } else if (st === 'finalizing') {
    kind = 'starting';
    text = 'Saving take…';
  } else if (st === 'paused' && pm === 'recording') {
    kind = 'paused';
    text = `Rec paused · ${formatTime(engine.getRecordElapsed(), true)}`;
  } else if (st === 'recording') {
    kind = 'live';
    text = `Rec · ${formatTime(engine.getRecordElapsed(), true)}`;
  } else {
    const armed = findTrack(state.armedTrackId);
    kind = 'idle';
    text = armed ? `Armed: ${armed.name}` : 'No track armed';
  }
  setTextIfChanged(shared.els.recText, text);
  if (shared.els.recStatus.dataset.kind !== kind) {
    shared.els.recStatus.dataset.kind = kind;
    shared.els.recStatus.className = `rec-status ${kind}`;
  }

  let lit = 0;
  if (st === 'recording') {
    const level = engine.getLevel();
    lit = clamp(Math.round(Math.pow(level, 0.5) * 8), 0, 8);
  }
  if (lit !== lastMeterLit) {
    lastMeterLit = lit;
    const segs = shared.els.meter.children;
    for (let i = 0; i < segs.length; i++) segs[i].classList.toggle('on', i < lit);
  }
}

function autoFollow(pos: number): void {
  if (performance.now() - state.lastManualScrollAt < 2800) return;
  const scroller = shared.els.rulerScroll;
  const viewW = scroller.clientWidth;
  const px = pos * state.pxPerSec;
  let target: number | null = null;
  if (px > state.scrollLeft + viewW - 44) target = px - viewW * 0.28;
  else if (px < state.scrollLeft - 1) target = Math.max(0, px - 24);
  if (target === null) return;
  const max = Math.max(0, scroller.scrollWidth - viewW);
  const next = clamp(target, 0, max);
  if (Math.abs(next - state.scrollLeft) > 0.5) applyScroll(next);
}

function frameTick(): void {
  if (state.loaded && state.project) {
    engine.tick();
    const st = engine.state;
    const pos = st === 'starting' || st === 'finalizing' ? engine.playhead : engine.getPosition();
    if (st === 'recording' && pos + 8 > state.timelineSeconds) extendTimelineTo(pos + 12);
    updatePlayheadUI(pos);
    updateLiveRecordingUI(pos);
    updateTransportLive(pos);
    if ((st === 'playing' || st === 'recording') && !state.isScrubbing) autoFollow(pos);
  }
  requestAnimationFrame(frameTick);
}

// ------------------------------------------------------------------- events

function bindEvents(): void {
  shared.els.btnProjects.addEventListener('click', () => void showProjects());
  shared.els.btnProjectTitle.addEventListener('click', () => void showProjects());
  shared.els.btnExport.addEventListener('click', openExportFlow);
  shared.els.tabBar.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('.tab-btn');
    const tab = btn?.dataset.tab as StudioTab | undefined;
    if (tab) setTab(tab);
  });

  shared.els.btnUndo.addEventListener('click', undo);
  shared.els.btnRedo.addEventListener('click', redo);
  shared.els.btnZoomOut.addEventListener('click', () => zoomTo(state.pxPerSec / 1.35));
  shared.els.btnZoomIn.addEventListener('click', () => zoomTo(state.pxPerSec * 1.35));
  shared.els.btnZoomFit.addEventListener('click', zoomFit);

  shared.els.arrStatus.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-global]');
    if (!btn) return;
    const action = btn.dataset.global;
    if (action === 'loop-off') {
      engine.setLoop(false);
      syncEngineUI();
    } else if (action === 'cancel-scissor') {
      state.scissorMode = false;
      syncEngineUI();
    } else if (action === 'paste') {
      pasteClipAtPlayhead();
    }
  });

  shared.els.btnAddTrack.addEventListener('click', openAddTrackFlow);

  shared.els.btnRewind.addEventListener('click', () => engine.rewind());
  shared.els.btnForward.addEventListener('click', () => engine.forward());
  shared.els.btnPlay.addEventListener('click', () => void onPlayButton());
  shared.els.btnRecord.addEventListener('click', () => void onRecordButton());
  shared.els.btnStop.addEventListener('click', () => engine.stop());

  shared.els.editStrip.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-edit]');
    if (!btn || (btn as HTMLButtonElement).disabled) return;
    const action = btn.dataset.edit;
    if (action === 'deselect') clearSelection();
    else if (action === 'scissor') toggleScissorMode();
    else if (action === 'split') splitSelectedAtPlayhead();
    else if (action === 'copy') copySelectedClip();
    else if (action === 'paste') pasteClipAtPlayhead();
    else if (action === 'duplicate') duplicateSelectedClip();
    else if (action === 'loop') toggleLoopForSelectedClip();
    else if (action === 'delete') deleteSelectedClip();
  });

  shared.els.tracks.addEventListener('click', onTracksClick);
  shared.els.tracks.addEventListener('pointerdown', onTracksPointerDown);
  shared.els.tracks.addEventListener('keydown', onTracksKeyDown);
  shared.els.tracks.addEventListener('input', (e) => {
    const target = e.target;
    if (target instanceof HTMLInputElement && target.type === 'range' && target.dataset.param) onRangeInput(target);
  });
  shared.els.tracks.addEventListener('change', (e) => {
    const target = e.target;
    if (target instanceof HTMLInputElement && target.type === 'range' && target.dataset.param) onRangeChange(target);
  });
  shared.els.tracks.addEventListener('scroll', handleTimelineScroll, true);

  shared.els.rulerScroll.addEventListener('pointerdown', onRulerPointerDown);
  shared.els.rulerScroll.addEventListener('scroll', handleTimelineScroll);
  window.addEventListener('pointermove', onScrubMove, { passive: false });
  window.addEventListener('pointerup', onScrubEnd);
  window.addEventListener('pointercancel', onScrubEnd);

  window.addEventListener('keydown', (e) => {
    if (hasOpenModal()) return;
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName ?? '';
    const typing = !!target && (target.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT');
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (mod && key === 'y') {
      e.preventDefault();
      redo();
      return;
    }
    if (mod && key === 'c') {
      if (state.selectedClip) {
        e.preventDefault();
        copySelectedClip();
      }
      return;
    }
    if (mod && key === 'v') {
      if (state.clipboard) {
        e.preventDefault();
        pasteClipAtPlayhead();
      }
      return;
    }
    if (mod && key === 'd') {
      if (state.selectedClip) {
        e.preventDefault();
        duplicateSelectedClip();
      }
      return;
    }
    if (mod || e.altKey) return;
    if (tag === 'BUTTON' || tag === 'A') {
      if (e.key === ' ' || e.key === 'Enter' || e.key === 'Escape') return;
    }
    if (e.key === ' ') {
      e.preventDefault();
      void onPlayButton();
    } else if (e.key === 'Escape') {
      if (state.scissorMode) {
        state.scissorMode = false;
        syncEngineUI();
      } else if (state.selectedClip) {
        clearSelection();
      }
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (state.selectedClip) {
        e.preventDefault();
        deleteSelectedClip();
      }
    } else if (key === 'r') {
      void onRecordButton();
    } else if (key === 's' && state.selectedClip) {
      splitSelectedAtPlayhead();
    } else if (key === 'l' && state.selectedClip) {
      toggleLoopForSelectedClip();
    }
  });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (state.loaded) renderArrangement();
    }, 140);
  });

  const updateDockPad = () => {
    document.documentElement.style.setProperty('--dock-h', `${shared.els.dock.offsetHeight}px`);
  };
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(updateDockPad);
    ro.observe(shared.els.dock);
  }
  window.addEventListener('resize', updateDockPad);
  updateDockPad();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (engine.state === 'starting' || engine.state === 'recording' || (engine.state === 'paused' && engine.pausedMode === 'recording')) {
        void engine.interruptRecording('Recording stopped when the app went to the background. Your take was saved.');
      }
      if (state.loaded && editRevision > savedRevision) void saveNow();
    } else if (state.loaded) {
      syncEngineUI();
      applyScroll(state.scrollLeft);
    }
  });

  window.addEventListener('pagehide', () => {
    if (state.loaded && engine.isBusyRecording()) {
      void engine.interruptRecording('Recording stopped when the page closed. Your take was saved.');
    }
    if (state.loaded && editRevision > savedRevision) void saveNow();
  });

  window.addEventListener('beforeunload', (e) => {
    const unsavedAudio = shared.memoryOnlyAudio && state.loaded;
    if (engine.isBusyRecording() || engine.state === 'starting' || unsavedAudio) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

// --------------------------------------------------------------------- boot

export async function boot(): Promise<void> {
  shared.els = initShell();
  state.pxPerSec = readZoom();
  bindEvents();
  showBusy('Starting studio…');
  try {
    const projects = await getAllProjects();
    let target: Project | undefined;
    let remembered: string | null = null;
    try {
      remembered = localStorage.getItem(LS_CURRENT);
    } catch {
      remembered = null;
    }
    if (remembered) target = projects.find((p) => p.id === remembered);
    if (!target && projects.length) target = projects[0];
    if (!target) {
      target = createProject('Untitled Song');
      await putProject(target);
    }
    await loadProjectIntoStudio(target);
    hideBusy();
    if (!shared.persistAsked) {
      shared.persistAsked = true;
      void requestPersistentStorage();
    }
    requestAnimationFrame(frameTick);
    try {
      if (!localStorage.getItem('mogar.welcomed') && !target.tracks.some((t) => t.clips.length > 0)) {
        localStorage.setItem('mogar.welcomed', '1');
        window.setTimeout(() => {
          toast('Welcome to Mogar Studio. Press REC on a track to arm it, then press the big record button.', 'info', 6000);
        }, 700);
      }
    } catch {
      // Welcome hint is optional.
    }
  } catch (err) {
    hideBusy();
    console.error('Mogar Studio could not start', err);
    openModal({
      title: 'Storage Problem',
      dismissible: false,
      className: 'modal-small',
      content: `<div class="confirm-body"><p class="confirm-msg">Mogar Studio could not open local storage on this device. Check that private browsing is off and that this site is allowed to store data, then reload the page.</p><p class="field-hint">${esc(err instanceof Error ? err.message : '')}</p><div class="modal-actions"><button type="button" class="btn btn-red" id="boot-reload">Reload</button></div></div>`,
      onMount: (h) => {
        h.el.querySelector<HTMLButtonElement>('#boot-reload')?.addEventListener('click', () => location.reload());
      },
    });
  }
}
