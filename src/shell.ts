import { icon } from './icons';

export interface Els {
  app: HTMLElement;
  btnProjects: HTMLButtonElement;
  btnExport: HTMLButtonElement;
  btnProjectTitle: HTMLButtonElement;
  projectName: HTMLElement;
  projectKicker: HTMLElement;
  saveState: HTMLElement;
  saveBanner: HTMLElement;
  btnUndo: HTMLButtonElement;
  btnRedo: HTMLButtonElement;
  btnZoomOut: HTMLButtonElement;
  btnZoomFit: HTMLButtonElement;
  btnZoomIn: HTMLButtonElement;
  tabBar: HTMLElement;
  tabButtons: HTMLButtonElement[];
  studio: HTMLElement;
  arrangement: HTMLElement;
  libraryView: HTMLElement;
  arrStatus: HTMLElement;
  rulerScroll: HTMLElement;
  rulerTrack: HTMLElement;
  tracks: HTMLElement;
  btnAddTrack: HTMLButtonElement;
  dock: HTMLElement;
  editStrip: HTMLElement;
  posTime: HTMLElement;
  totalTime: HTMLElement;
  recStatus: HTMLElement;
  recText: HTMLElement;
  meter: HTMLElement;
  btnRewind: HTMLButtonElement;
  btnPlay: HTMLButtonElement;
  btnRecord: HTMLButtonElement;
  btnStop: HTMLButtonElement;
  btnForward: HTMLButtonElement;
  busy: HTMLElement;
  busyText: HTMLElement;
}

let cachedEls: Els | null = null;

function must<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

export function initShell(): Els {
  if (cachedEls) return cachedEls;
  const app = must<HTMLElement>('app');
  app.innerHTML = `
    <header class="topbar">
      <div class="brand" aria-label="Mogar Studio">
        <div class="brand-mark">${icon('bolt', 19)}</div>
        <div class="brand-text">
          <span class="brand-main">MOGAR</span>
          <span class="brand-sub">STUDIO</span>
        </div>
      </div>
      <div class="top-actions">
        <button type="button" class="top-btn" id="btn-projects" title="Open your songs">${icon('folder', 18)}<span>Songs</span></button>
        <button type="button" class="top-btn top-btn-red" id="btn-export" title="Export a finished song">${icon('download', 18)}<span>Export</span></button>
      </div>
    </header>

    <div class="project-bar">
      <button type="button" class="project-title-btn" id="btn-project-title" title="Open your songs">
        <span class="project-kicker" id="project-kicker">CURRENT SONG</span>
        <span class="project-title-line"><span id="project-name">Loading…</span>${icon('chevronDown', 18)}</span>
      </button>
      <span id="save-state" class="save-state" role="status" aria-live="polite"></span>
    </div>
    <div id="save-banner" class="save-banner" hidden></div>

    <nav id="tabbar" class="tabbar" role="tablist" aria-label="Studio sections">
      <button type="button" class="tab-btn active" role="tab" id="tab-record" data-tab="record" aria-selected="true" aria-controls="arrangement">Record</button>
      <button type="button" class="tab-btn" role="tab" id="tab-tracks" data-tab="tracks" aria-selected="false" aria-controls="arrangement">Tracks</button>
      <button type="button" class="tab-btn" role="tab" id="tab-mixer" data-tab="mixer" aria-selected="false" aria-controls="arrangement">Mixer</button>
      <button type="button" class="tab-btn" role="tab" id="tab-effects" data-tab="effects" aria-selected="false" aria-controls="arrangement">Effects</button>
      <button type="button" class="tab-btn" role="tab" id="tab-library" data-tab="library" aria-selected="false" aria-controls="library-view">Library</button>
    </nav>

    <main id="studio" data-tab="record">
      <section id="arrangement" class="arrangement" aria-label="Timeline and tracks">
        <div class="arr-head">
          <div class="arr-heading">
            <span class="eyebrow">RECORDING DESK</span>
            <h1>Arrangement</h1>
          </div>
          <div class="arr-tools">
            <button type="button" class="tool-btn" id="btn-undo" aria-label="Undo" title="Undo">${icon('undo', 19)}</button>
            <button type="button" class="tool-btn" id="btn-redo" aria-label="Redo" title="Redo">${icon('redo', 19)}</button>
            <span class="tool-sep" aria-hidden="true"></span>
            <button type="button" class="tool-btn" id="btn-zoom-out" aria-label="Zoom out timeline" title="Zoom out">${icon('zoomOut', 19)}</button>
            <button type="button" class="tool-btn tool-fit" id="btn-zoom-fit" aria-label="Fit song to screen" title="Fit song to screen">FIT</button>
            <button type="button" class="tool-btn" id="btn-zoom-in" aria-label="Zoom in timeline" title="Zoom in">${icon('zoomIn', 19)}</button>
          </div>
        </div>
        <div id="arr-status" class="arr-status" aria-live="polite"></div>
        <div class="ruler-sticky">
          <div class="ruler-scroll timeline-scroll" id="ruler-scroll" aria-label="Time ruler. Drag to move the playhead.">
            <div class="ruler-track" id="ruler-track"></div>
          </div>
        </div>
        <div id="tracks" class="tracks"></div>
        <div class="add-track-wrap">
          <button type="button" id="btn-add-track" class="add-track">${icon('plus', 20)}<span>ADD TRACK</span></button>
        </div>
      </section>
      <section id="library-view" class="library-view" aria-label="Song library" hidden></section>
    </main>

    <div id="dock" class="dock" data-state="stopped">
      <div id="toast-root" class="toast-root" aria-live="polite"></div>
      <div id="edit-strip" class="edit-strip" hidden></div>
      <div class="transport" role="group" aria-label="Transport controls">
        <div class="transport-info">
          <div class="time-display" aria-live="off">
            <span id="pos-time" class="pos-time">0:00.0</span>
            <span id="total-time" class="total-time">/ 0:00</span>
          </div>
          <div id="rec-status" class="rec-status idle">
            <span class="rec-dot" aria-hidden="true"></span>
            <span id="rec-text" class="rec-text">No track armed</span>
          </div>
          <div id="meter" class="meter" aria-hidden="true">
            <span class="meter-seg"></span><span class="meter-seg"></span><span class="meter-seg"></span><span class="meter-seg"></span>
            <span class="meter-seg"></span><span class="meter-seg"></span><span class="meter-seg"></span><span class="meter-seg"></span>
          </div>
        </div>
        <div class="transport-buttons">
          <button type="button" id="btn-rewind" class="t-btn t-small" aria-label="Rewind 5 seconds" title="Rewind 5 seconds">${icon('rewind', 22)}</button>
          <button type="button" id="btn-play" class="t-btn t-play" aria-label="Play" title="Play">${icon('play', 24)}</button>
          <button type="button" id="btn-record" class="t-btn t-rec" aria-label="Record" title="Record">${icon('recordRing', 32)}</button>
          <button type="button" id="btn-stop" class="t-btn t-small" aria-label="Stop" title="Stop">${icon('stop', 22)}</button>
          <button type="button" id="btn-forward" class="t-btn t-small" aria-label="Fast forward 5 seconds" title="Fast forward 5 seconds">${icon('forward', 22)}</button>
        </div>
      </div>
    </div>

    <div id="modals"></div>
    <div id="busy" class="busy hidden" role="status" aria-live="polite">
      <div class="busy-card">
        <div class="spinner" aria-hidden="true"></div>
        <div class="busy-text">Working…</div>
      </div>
    </div>
  `;

  cachedEls = {
    app,
    btnProjects: must('btn-projects'),
    btnExport: must('btn-export'),
    btnProjectTitle: must('btn-project-title'),
    projectName: must('project-name'),
    projectKicker: must('project-kicker'),
    saveState: must('save-state'),
    saveBanner: must('save-banner'),
    btnUndo: must('btn-undo'),
    btnRedo: must('btn-redo'),
    btnZoomOut: must('btn-zoom-out'),
    btnZoomFit: must('btn-zoom-fit'),
    btnZoomIn: must('btn-zoom-in'),
    tabBar: must('tabbar'),
    tabButtons: Array.from(document.querySelectorAll<HTMLButtonElement>('#tabbar .tab-btn')),
    studio: must('studio'),
    arrangement: must('arrangement'),
    libraryView: must('library-view'),
    arrStatus: must('arr-status'),
    rulerScroll: must('ruler-scroll'),
    rulerTrack: must('ruler-track'),
    tracks: must('tracks'),
    btnAddTrack: must('btn-add-track'),
    dock: must('dock'),
    editStrip: must('edit-strip'),
    posTime: must('pos-time'),
    totalTime: must('total-time'),
    recStatus: must('rec-status'),
    recText: must('rec-text'),
    meter: must('meter'),
    btnRewind: must('btn-rewind'),
    btnPlay: must('btn-play'),
    btnRecord: must('btn-record'),
    btnStop: must('btn-stop'),
    btnForward: must('btn-forward'),
    busy: must('busy'),
    busyText: must<HTMLElement>('busy').querySelector<HTMLElement>('.busy-text')!,
  };
  return cachedEls;
}
