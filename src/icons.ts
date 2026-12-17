const P: Record<string, string> = {
  folder:
    '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"/>',
  download: '<path d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M4 20h16"/>',
  upload: '<path d="M12 16V4m0 0 4.5 4.5M12 4 7.5 8.5M4 20h16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h9.5a5.5 5.5 0 0 1 0 11H10" transform="translate(0 -6)"/>',
  redo: '<path d="m15 7 5 5-5 5"/><path d="M20 12h-9.5a5.5 5.5 0 0 0 0 11H14" transform="translate(0 -6)"/>',
  zoomIn: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5M10.5 7.5v6M7.5 10.5h6"/>',
  zoomOut: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5M7.5 10.5h6"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  rewind:
    '<path d="M11 6 4 12l7 6z" fill="currentColor" stroke="none"/><path d="M20 6l-7 6 7 6z" fill="currentColor" stroke="none"/><path d="M2.5 6v12" stroke-width="2.4"/>',
  forward:
    '<path d="M13 6l7 6-7 6z" fill="currentColor" stroke="none"/><path d="M4 6l7 6-7 6z" fill="currentColor" stroke="none"/><path d="M21.5 6v12" stroke-width="2.4"/>',
  play: '<path d="M7 4.5v15l13-7.5z" fill="currentColor" stroke="none"/>',
  pause:
    '<rect x="6" y="5" width="4.2" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="13.8" y="5" width="4.2" height="14" rx="1" fill="currentColor" stroke="none"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none"/>',
  record: '<circle cx="12" cy="12" r="7" fill="currentColor" stroke="none"/>',
  recordRing: '<circle cx="12" cy="12" r="6.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".45"/>',
  trash:
    '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5"/>',
  pencil: '<path d="M4 20h4l11-11a2.1 2.1 0 0 0-3-3L5 17z"/><path d="m14.5 6.5 3 3"/>',
  headphones:
    '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="13" width="4" height="7" rx="1.5"/><rect x="17" y="13" width="4" height="7" rx="1.5"/>',
  speaker:
    '<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>',
  speakerOff:
    '<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  solo: '<circle cx="12" cy="12" r="8.5"/><path d="M9.5 8.5h1.8v7H9.3M13 15.5l2.2-7h.1l2.2 7M13.8 13.3h3"/>',
  copy: '<rect x="8" y="8" width="11" height="12" rx="1.5"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v10A1.5 1.5 0 0 0 5.5 17H8"/>',
  duplicate: '<rect x="4" y="4" width="11" height="11" rx="1.5"/><rect x="9" y="9" width="11" height="11" rx="1.5"/>',
  scissor:
    '<circle cx="6" cy="7" r="2.6"/><circle cx="6" cy="17" r="2.6"/><path d="M8.2 8.5 20 17M8.2 15.5 20 7"/>',
  paste:
    '<path d="M9 4.5h6v3H9z"/><path d="M8 6H5.5A1.5 1.5 0 0 0 4 7.5v11A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5v-11A1.5 1.5 0 0 0 18.5 6H16"/>',
  loop: '<path d="M17 2.5 20.5 6 17 9.5"/><path d="M3.5 11.5v-2A3.5 3.5 0 0 1 7 6h13"/><path d="M7 21.5 3.5 18 7 14.5"/><path d="M20.5 12.5v2A3.5 3.5 0 0 1 17 18H4"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  sliders:
    '<path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5"/>',
  music: '<path d="M9 18V5l10-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  alert: '<path d="M12 3.5 22 20H2z"/><path d="M12 9.5v5M12 17.2v.3"/>',
  split:
    '<path d="M12 3v6M12 15v6"/><path d="M5 12h4M15 12h4"/><path d="M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.5v.3"/>',
  save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  wave: '<path d="M3 12v0M6 8v8M9 5v14M12 9v6M15 4v16M18 8v8M21 11v2"/>',
  backup:
    '<path d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5"/><path d="M4 15v4.5h16V15"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5.3l3.3 2"/>',
  more: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  guitar:
    '<path d="M14.5 3.5 20.5 9.5M13 5l6 6"/><path d="M11.5 8.5c2 0 3.5 1.5 3.5 3.5 0 1.3-.6 2-1.4 2.8-.8.8-1.2 1.6-1.6 2.7-.7 2-2.6 3.3-4.8 3.3a5.2 5.2 0 0 1-5.2-5.2c0-2.2 1.3-4.1 3.3-4.8 1.1-.4 1.9-.8 2.7-1.6.8-.8 1.5-1.4 2.8-1.4"/><circle cx="8" cy="15.5" r="1.6"/>',
  bass:
    '<path d="M15 3.5 20.5 9M14 5l6 5.5"/><path d="M10.5 9.5c2.4 0 4 1.6 4 4 0 3-2 5.5-5 5.5a4.8 4.8 0 0 1-5-5c0-2.4 1.3-4.5 3.5-4.5 1 0 1.5.3 2.5 0z"/><circle cx="8" cy="15" r="1.4"/>',
  vox: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7"/>',
  bolt: '<path d="M13 2 4 14h6l-1 8 9-12h-6z" fill="currentColor" stroke="none"/>',
};

export function icon(name: string, size = 20, cls = ''): string {
  const body = P[name] ?? '';
  return `<svg class="ico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="square" stroke-linejoin="miter" shape-rendering="crispEdges" aria-hidden="true" focusable="false">${body}</svg>`;
}

export function trackGlyph(type: string): string {
  if (type === 'bass') return icon('bass', 18);
  if (type === 'vocals' || type === 'backing') return icon('vox', 18);
  if (type === 'other') return icon('music', 18);
  return icon('guitar', 18);
}
