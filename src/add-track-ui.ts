import { icon, trackGlyph } from './icons';
import { openModal } from './modals';
import {
  TRACK_TYPES,
  nextTrackName,
  type Project,
  type TrackType,
} from './types';
import { esc } from './ui';

export function openAddTrackModal(
  project: Project,
  onAdd: (type: TrackType, name: string) => void,
): void {
  let selectedType: TrackType = 'vocals';
  let nameTouched = false;
  let lastName = nextTrackName(project, selectedType);

  const typeButtons = TRACK_TYPES.map((t) => {
    const colorStyle = `style="--tc:${t.color}"`;
    return `<button type="button" class="type-option" data-type="${t.key}" ${colorStyle} aria-pressed="${t.key === selectedType}">
      <span class="type-glyph">${trackGlyph(t.key)}</span>
      <span class="type-label">${t.label}</span>
    </button>`;
  }).join('');

  openModal({
    title: 'Add a Track',
    className: 'modal-add-track',
    content: `
      <form class="form" novalidate>
        <div class="field">
          <span class="field-label">What are you recording?</span>
          <div class="type-grid" role="group" aria-label="Track type">${typeButtons}</div>
        </div>
        <label class="field">
          <span class="field-label">Track name</span>
          <input class="text-input" type="text" name="trackName" maxlength="40" autocomplete="off" value="${esc(lastName)}" placeholder="Track name">
        </label>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-act="cancel">Cancel</button>
          <button type="submit" class="btn btn-red">${icon('plus', 18)} Add track</button>
        </div>
      </form>`,
    onMount: (h) => {
      const form = h.el.querySelector<HTMLFormElement>('form')!;
      const nameInput = h.el.querySelector<HTMLInputElement>('input[name="trackName"]')!;
      const buttons = Array.from(h.el.querySelectorAll<HTMLButtonElement>('.type-option'));

      const select = (key: TrackType) => {
        selectedType = key;
        buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === key)));
        if (!nameTouched) {
          lastName = nextTrackName(project, key);
          nameInput.value = lastName;
        }
      };

      buttons.forEach((b) => {
        b.addEventListener('click', () => select(b.dataset.type as TrackType));
      });
      nameInput.addEventListener('input', () => {
        nameTouched = nameInput.value.trim() !== '' && nameInput.value.trim() !== lastName;
        if (nameInput.value.trim() === lastName) nameTouched = false;
      });

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const typed = nameInput.value.trim();
        const finalName = (typed || nextTrackName(project, selectedType)).slice(0, 40);
        h.close();
        onAdd(selectedType, finalName);
      });
      h.el.querySelector<HTMLButtonElement>('[data-act="cancel"]')?.addEventListener('click', () => h.close());
      requestAnimationFrame(() => nameInput.select());
    },
  });
}
