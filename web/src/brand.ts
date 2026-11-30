const PAGEY_BODY =
  "M 20 25 A 12 12 0 0 1 32 13 L 61.3 13 C 63.5 13 64.7 13.6 65.9 14.8 L 78.2 27.1 C 79.4 28.3 80 29.5 80 31.7 L 80 78 C 80 86.2 71.5 88.2 65 83.2 C 56.5 76.6 43.5 76.6 35 83.2 C 28.5 88.2 20 86.2 20 78 Z";

export function pageyLogoSvg(size: number, uid: string): string {
  const isMini = size < 36;
  const viewBox = isMini ? "9 6 82 88" : "2 2 96 96";
  const haloWidth = isMini ? "9.6" : "11.8";
  const shadowAttr = isMini ? "" : ` filter="url(#${uid}-shadow)"`;

  return `<svg viewBox="${viewBox}" width="${size}" height="${size}" fill="none" aria-hidden="true">
  <defs>
    <filter id="${uid}-shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="2.2" stdDeviation="2.4" flood-color="#0A0E18" flood-opacity="0.22"/>
    </filter>
  </defs>
  <g${shadowAttr}>
    <path d="${PAGEY_BODY}" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="${haloWidth}" stroke-linejoin="round" stroke-linecap="round"/>
    <path class="p-body" d="${PAGEY_BODY}" fill="#FFFFFF" stroke="#0C0D10" stroke-width="4.1" stroke-linejoin="round" stroke-linecap="round"/>
    <g stroke="#0C0D10" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path class="p-fold" d="M 64 13.5 L 64 24.6 A 4.4 4.4 0 0 0 68.4 29 L 79.5 29" stroke-width="3.8"/>
      <line class="p-eye p-eye-l" x1="39.2" y1="43.5" x2="39.2" y2="49.8" stroke-width="5.1"/>
      <line class="p-eye p-eye-r" x1="57.8" y1="43.5" x2="57.8" y2="49.8" stroke-width="5.1"/>
      <path class="p-mouth" d="M 42.5 57.2 C 45.0 62.0 52.0 62.0 54.5 57.2" stroke-width="4.0"/>
    </g>
  </g>
</svg>`;
}

const TOOLBOX_HANDLE =
  "M 37 25 L 37 18 A 6 6 0 0 1 43 12 L 57 12 A 6 6 0 0 1 63 18 L 63 25";

const TOOLBOX_BODY =
  "M 18 35 A 11 11 0 0 1 29 24 L 71 24 A 11 11 0 0 1 82 35 L 82 72 A 11 11 0 0 1 71 83 L 29 83 A 11 11 0 0 1 18 72 Z";

export function pageyToolLogoSvg(size: number): string {
  return `<svg viewBox="6 4 88 92" width="${size}" height="${size}" fill="none" aria-hidden="true">
  <g>
    <path d="${TOOLBOX_HANDLE}" stroke="#FFFFFF" stroke-width="9.6" stroke-linejoin="round" stroke-linecap="round"/>
    <path d="${TOOLBOX_BODY}" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="9.6" stroke-linejoin="round" stroke-linecap="round"/>
    <path class="t-handle" d="${TOOLBOX_HANDLE}" stroke="#0C0D10" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round"/>
    <path class="t-body" d="${TOOLBOX_BODY}" fill="#FFFFFF" stroke="#0C0D10" stroke-width="4.4" stroke-linejoin="round"/>
    <g stroke="#0C0D10" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path d="M 19 41 L 81 41" stroke-width="3.2" stroke-opacity="0.26"/>
      <path d="M 45 41 L 55 41" stroke-width="4.4"/>
      <line class="t-eye" x1="38.5" y1="53" x2="38.5" y2="59" stroke-width="5.2"/>
      <line class="t-eye" x1="61.5" y1="53" x2="61.5" y2="59" stroke-width="5.2"/>
      <path class="t-mouth" d="M 44 66 C 46.8 70.5 53.2 70.5 56 66" stroke-width="4.2"/>
    </g>
  </g>
</svg>`;
}
