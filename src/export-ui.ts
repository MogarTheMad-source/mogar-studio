import { getExportPlan, exportSong, type ExportFormat } from './audio/export';
import { icon } from './icons';
import { openModal } from './modals';
import { formatBytes, formatTime, sanitizeFileName, type Project } from './types';
import { esc } from './ui';

export interface ExportApi {
  getProject: () => Project;
  getBuffers: () => Map<string, AudioBuffer>;
  isBusyRecording: () => boolean;
  prepareForExport: () => void;
}

function triggerLinkDownload(url: string, fileName: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function openExportModal(api: ExportApi): void {
  if (api.isBusyRecording()) return;
  api.prepareForExport();
  const project = api.getProject();
  const plan = getExportPlan(project);
  const baseName = sanitizeFileName(project.name);
  const mutedCount = project.tracks.filter((t) => t.mute).length;
  const clipCount = plan.audibleTracks.reduce((sum, t) => sum + t.clips.length, 0);
  const notes: string[] = [];
  if (plan.anySolo) notes.push('Solo is on, so only soloed tracks are included in the mix.');
  if (mutedCount > 0) notes.push(`${mutedCount} muted track${mutedCount === 1 ? ' is' : 's are'} left out.`);
  if (plan.tail > 0 && plan.hasClips) {
    notes.push(`Length includes ${plan.tail.toFixed(1)} s of effect tail.`);
  }

  const content = `
    <div class="export-body">
      <p class="export-intro">Mogar Studio renders your real recordings, edits, volumes and effects into one stereo file.</p>
      <div class="export-stats">
        <div class="export-stat"><span>Length</span><strong>${plan.hasClips ? formatTime(plan.total, true) : '—'}</strong></div>
        <div class="export-stat"><span>Tracks</span><strong>${plan.audibleTracks.filter((t) => t.clips.length > 0).length}</strong></div>
        <div class="export-stat"><span>Clips</span><strong>${clipCount}</strong></div>
      </div>
      ${
        plan.hasClips
          ? ''
          : `<div class="notice notice-error">${icon('alert', 18)}<span>Nothing to export yet. Add a recording to a track that is not muted, then try again.</span></div>`
      }
      ${notes.length ? `<p class="export-note">${notes.map((n) => esc(n)).join(' ')}</p>` : ''}
      <div class="export-options">
        <button type="button" class="export-option" id="export-wav" ${plan.hasClips ? '' : 'disabled'}>
          <span class="export-format">WAV</span>
          <span class="export-desc">Lossless · 16-bit stereo · 44.1 kHz</span>
          <span class="export-go">${icon('download', 18)}</span>
        </button>
        <button type="button" class="export-option" id="export-mp3" ${plan.hasClips ? '' : 'disabled'}>
          <span class="export-format">MP3</span>
          <span class="export-desc">192 kbps stereo · smaller file</span>
          <span class="export-go">${icon('download', 18)}</span>
        </button>
      </div>
      <div id="export-msg" class="export-msg" role="status" aria-live="polite"></div>
      <div id="export-result" class="export-result" hidden></div>
      <p class="export-footnote">Files are named “${esc(baseName)}”. If a download does not start, use the download link that appears here.</p>
    </div>`;

  const urls: string[] = [];
  let exporting = false;

  openModal({
    title: 'Export Song',
    className: 'modal-export',
    content,
    onMount: (h) => {
      const msg = h.el.querySelector<HTMLElement>('#export-msg')!;
      const resultEl = h.el.querySelector<HTMLElement>('#export-result')!;
      const wavBtn = h.el.querySelector<HTMLButtonElement>('#export-wav')!;
      const mp3Btn = h.el.querySelector<HTMLButtonElement>('#export-mp3')!;

      const setButtons = (disabled: boolean) => {
        wavBtn.disabled = disabled || !plan.hasClips;
        mp3Btn.disabled = disabled || !plan.hasClips;
      };
      const setMsg = (text: string, kind: '' | 'error' | 'ok' = '') => {
        msg.className = `export-msg ${kind ? `export-msg-${kind}` : ''}`;
        msg.textContent = text;
      };

      const runExport = async (format: ExportFormat) => {
        if (exporting) return;
        exporting = true;
        setButtons(true);
        resultEl.hidden = true;
        resultEl.innerHTML = '';
        setMsg(format === 'wav' ? 'Rendering mix…' : 'Rendering mix…');
        wavBtn.classList.toggle('busy', format === 'wav');
        mp3Btn.classList.toggle('busy', format === 'mp3');
        try {
          const result = await exportSong(project, api.getBuffers(), format, baseName, (label) => {
            if (label === 'Done') return;
            if (format === 'mp3' && /Encoding MP3/.test(label)) setMsg('Encoding MP3… this can take a few seconds.');
            else setMsg(label);
          });
          const url = URL.createObjectURL(result.blob);
          urls.push(url);
          setMsg(
            format === 'wav'
              ? 'WAV export is ready. Your download should start now.'
              : 'MP3 export is ready. Your download should start now.',
            'ok',
          );
          resultEl.hidden = false;
          resultEl.innerHTML = `
            <div class="export-result-head">${icon('check', 18)}<strong>${esc(result.fileName)}</strong></div>
            <div class="export-result-meta">
              ${formatTime(result.duration, true)} · ${format.toUpperCase()} · ${formatBytes(result.blob.size)}${result.normalizedDb < -0.05 ? ` · mix lowered ${Math.abs(result.normalizedDb).toFixed(1)} dB to stop clipping` : ''}
            </div>
            <a class="btn btn-red btn-download" href="${url}" download="${esc(result.fileName)}">${icon('download', 18)} Download again</a>`;
          triggerLinkDownload(url, result.fileName);
        } catch (err) {
          console.error('Export failed', err);
          setMsg(err instanceof Error ? err.message : 'The export failed. Try WAV instead.', 'error');
        } finally {
          exporting = false;
          setButtons(false);
          wavBtn.classList.remove('busy');
          mp3Btn.classList.remove('busy');
        }
      };

      wavBtn.addEventListener('click', () => void runExport('wav'));
      mp3Btn.addEventListener('click', () => void runExport('mp3'));
    },
    onClose: () => {
      for (const url of urls) URL.revokeObjectURL(url);
    },
  });
}
