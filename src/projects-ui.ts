import {
  deleteAudioRecord,
  getAllProjects,
  getProject,
  getStorageInfo,
  putAudioRecord,
  putProject,
  type StorageInfo,
} from './db';
import { buildProjectBackup, parseProjectBackup } from './audio/export';
import { icon } from './icons';
import { confirmDialog, hideBusy, openModal, promptText, showBusy, toast } from './modals';
import {
  formatBytes,
  formatTime,
  projectEnd,
  sanitizeFileName,
  type Project,
} from './types';
import { downloadBlob, esc, formatDate } from './ui';

export interface ProjectsApi {
  getActiveProjectId: () => string | null;
  isRecording: () => boolean;
  onOpen: (id: string) => Promise<boolean>;
  onNew: (name: string) => Promise<boolean>;
  onRename: (id: string, name: string) => Promise<boolean>;
  onDuplicate: (id: string) => Promise<boolean>;
  onDelete: (id: string, name: string) => Promise<boolean>;
}

export interface LibraryPanel {
  refresh: () => Promise<void>;
  destroy: () => void;
}

function projectMeta(p: Project): string {
  const tracks = p.tracks.length;
  const takes = p.tracks.reduce((n, t) => n + t.clips.length, 0);
  const len = projectEnd(p);
  return `${tracks} track${tracks === 1 ? '' : 's'} · ${takes} take${takes === 1 ? '' : 's'} · ${formatTime(len)} · Edited ${formatDate(p.updatedAt)}`;
}

function storageHtml(info: StorageInfo): string {
  if (!info.supported) {
    return `<div class="storage-card">
      <div class="storage-title">${icon('save', 17)}<span>On-device storage</span></div>
      <p class="storage-line">This browser does not give a storage estimate. Songs and audio stay on this device until you clear site data or uninstall the browser.</p>
      <p class="storage-note">Back up songs you want to keep. Backups include every original take.</p>
    </div>`;
  }
  const ratio = info.quota > 0 ? Math.min(1, info.usage / info.quota) : 0;
  const low = ratio > 0.85 || info.quota - info.usage < 40 * 1024 * 1024;
  const pct = Math.max(1, Math.round(ratio * 100));
  return `<div class="storage-card ${low ? 'storage-low' : ''}">
    <div class="storage-title">${icon('save', 17)}<span>On-device storage</span><strong>${formatBytes(info.quota - info.usage)} free</strong></div>
    <div class="storage-bar" role="img" aria-label="${pct}% of available storage used"><span style="width:${pct}%"></span></div>
    <p class="storage-line">${formatBytes(info.usage)} used of ${formatBytes(info.quota)} available${info.persisted ? ' · protected from automatic clean-up' : ''}</p>
    ${
      low
        ? `<p class="storage-warning">${icon('alert', 16)}<span>Storage is almost full. Back up and delete old songs before recording more. New takes may fail to save.</span></p>`
        : ''
    }
    <p class="storage-note">Long takes are saved as lossless WAV, so they use space quickly. Songs stay on this device until you clear browser data for this site. Use <strong>Back up</strong> to keep a copy.</p>
  </div>`;
}

function projectRowHtml(p: Project, active: boolean): string {
  const nameAttr = esc(p.name);
  return `<div class="proj-row ${active ? 'proj-active' : ''}" data-proj-id="${p.id}" data-proj-name="${nameAttr}">
    <div class="proj-line1">
      <span class="proj-name">${esc(p.name)}</span>
      ${active ? '<span class="badge-live">Open now</span>' : ''}
      <button type="button" class="btn btn-small ${active ? 'btn-ghost' : 'btn-red'}" data-proj-action="open">${active ? 'Continue' : 'Open'}</button>
    </div>
    <div class="proj-meta">${esc(projectMeta(p))}</div>
    <div class="proj-actions">
      <button type="button" class="chip-btn" data-proj-action="rename">${icon('pencil', 15)} Rename</button>
      <button type="button" class="chip-btn" data-proj-action="duplicate">${icon('duplicate', 15)} Duplicate</button>
      <button type="button" class="chip-btn" data-proj-action="backup">${icon('backup', 15)} Backup</button>
      <button type="button" class="chip-btn chip-btn-danger" data-proj-action="delete">${icon('trash', 15)} Delete</button>
    </div>
  </div>`;
}

/**
 * Renders the song library (new song, import, list, storage info) into any
 * container: the inline LIBRARY tab or the Songs dialog.
 */
export function mountProjectsLibrary(
  container: HTMLElement,
  api: ProjectsApi,
  opts: { onClose?: () => void } = {},
): LibraryPanel {
  let busy = false;
  let alive = true;

  const close = () => {
    opts.onClose?.();
  };

  const refresh = async (): Promise<void> => {
    if (!alive) return;
    const [projects, storage] = await Promise.all([getAllProjects(), getStorageInfo()]);
    if (!alive) return;
    const activeId = api.getActiveProjectId();
    const sorted = projects.sort((a, b) => b.updatedAt - a.updatedAt);
    container.innerHTML = `
      <div class="projects-body">
        <p class="projects-intro">Every song is saved on this device. No account needed.</p>
        <form class="new-song-form" id="new-song-form" novalidate>
          <input class="text-input" id="new-song-name" type="text" maxlength="60" autocomplete="off" placeholder="Name your next song" aria-label="New song name">
          <button type="submit" class="btn btn-red">${icon('plus', 18)} New song</button>
        </form>
        <div class="projects-toolbar">
          <span class="eyebrow">${sorted.length} SONG${sorted.length === 1 ? '' : 'S'}</span>
          <button type="button" class="chip-btn" data-proj-action="import">${icon('upload', 15)} Import backup</button>
          <input type="file" id="import-backup" class="visually-hidden" accept=".mogar,.zip,application/zip" tabindex="-1" aria-hidden="true">
        </div>
        <div class="proj-list" id="proj-list">
          ${sorted.length ? sorted.map((p) => projectRowHtml(p, p.id === activeId)).join('') : '<p class="proj-empty">No songs yet. Name one above and press New song.</p>'}
        </div>
        ${storageHtml(storage)}
        <p class="projects-footnote">Backup files use the .mogar format. They include the project, every edit and every original take. Import a backup on any device to keep working.</p>
      </div>`;

    const form = container.querySelector<HTMLFormElement>('#new-song-form');
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = container.querySelector<HTMLInputElement>('#new-song-name');
      const name = (input?.value.trim() || 'Untitled Song').slice(0, 60);
      if (busy) return;
      busy = true;
      try {
        const ok = await api.onNew(name);
        if (ok) close();
      } finally {
        busy = false;
      }
    });

    const fileInput = container.querySelector<HTMLInputElement>('#import-backup');
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (file) await importFile(file);
    });
  };

  const importFile = async (file: File) => {
    if (busy) return;
    busy = true;
    showBusy('Importing backup…');
    const insertedAudio: string[] = [];
    try {
      if (file.size > 900 * 1024 * 1024) {
        throw new Error('That backup is very large (over 900 MB). Import it on a device with more free storage.');
      }
      const buffer = await file.arrayBuffer();
      const { project, audio } = parseProjectBackup(buffer);
      for (const record of audio) {
        record.projectId = project.id;
        await putAudioRecord(record);
        insertedAudio.push(record.id);
      }
      await putProject(project);
      toast(`Imported “${project.name}” with ${audio.length} recording${audio.length === 1 ? '' : 's'}.`, 'success');
    } catch (err) {
      for (const id of insertedAudio) {
        try {
          await deleteAudioRecord(id);
        } catch {
          // Best-effort clean-up of a failed import.
        }
      }
      toast(err instanceof Error ? err.message : 'The backup could not be imported.', 'error');
    } finally {
      busy = false;
      hideBusy();
      await refresh();
    }
  };

  const onClick = async (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    const btn = target.closest<HTMLButtonElement>('[data-proj-action]');
    if (!btn || !container.contains(btn)) return;
    const action = btn.dataset.projAction;
    if (action === 'import') {
      container.querySelector<HTMLInputElement>('#import-backup')?.click();
      return;
    }
    const row = btn.closest<HTMLElement>('.proj-row');
    const id = row?.dataset.projId;
    const name = row?.dataset.projName ?? 'this song';
    if (!id || busy) return;

    if (action === 'open') {
      if (id === api.getActiveProjectId()) {
        close();
        return;
      }
      busy = true;
      btn.disabled = true;
      try {
        const ok = await api.onOpen(id);
        if (ok) close();
      } finally {
        busy = false;
        btn.disabled = false;
      }
      return;
    }

    if (action === 'rename') {
      busy = true;
      const next = await promptText({
        title: 'Rename Song',
        label: 'Song name',
        initial: name,
        confirmLabel: 'Save name',
        maxLength: 60,
      });
      if (next && next !== name) {
        const ok = await api.onRename(id, next.slice(0, 60));
        if (!ok) toast('The song could not be renamed.', 'error');
      }
      busy = false;
      await refresh();
      return;
    }

    if (action === 'duplicate') {
      busy = true;
      btn.disabled = true;
      try {
        const ok = await api.onDuplicate(id);
        if (ok) toast('Song duplicated.', 'success');
        else toast('The song could not be duplicated.', 'error');
      } finally {
        busy = false;
        btn.disabled = false;
      }
      await refresh();
      return;
    }

    if (action === 'backup') {
      busy = true;
      const originalHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = 'Packing…';
      try {
        const project = await getProject(id);
        if (!project) throw new Error('That song could not be found.');
        const blob = await buildProjectBackup(project);
        downloadBlob(blob, `${sanitizeFileName(project.name)}.mogar`);
        toast(`Backup of “${project.name}” is downloading.`, 'success');
      } catch (err) {
        toast(err instanceof Error ? err.message : 'The backup could not be made.', 'error');
      } finally {
        busy = false;
        btn.disabled = false;
        btn.innerHTML = originalHtml;
      }
      return;
    }

    if (action === 'delete') {
      const ok = await confirmDialog({
        title: 'Delete this song?',
        message: `“${name}” and its recordings will be removed from this device. This cannot be undone. Back up the song first if you want to keep a copy.`,
        confirmLabel: 'Delete song',
      });
      if (!ok) return;
      busy = true;
      try {
        await api.onDelete(id, name);
      } finally {
        busy = false;
      }
      await refresh();
    }
  };

  container.addEventListener('click', onClick);

  return {
    refresh,
    destroy: () => {
      alive = false;
      container.removeEventListener('click', onClick);
    },
  };
}

export function openProjectsModal(api: ProjectsApi): void {
  let panel: LibraryPanel | null = null;

  openModal({
    title: 'Your Songs',
    className: 'modal-projects',
    content: `<div class="modal-loading"><span class="spinner"></span><span>Loading songs…</span></div>`,
    onMount: (h) => {
      const body = h.el.querySelector<HTMLElement>('.modal-body');
      if (!body) return;
      panel = mountProjectsLibrary(body, api, {
        onClose: () => h.close(),
      });
      void panel.refresh();
    },
    onClose: () => {
      panel?.destroy();
      panel = null;
    },
  });
}
