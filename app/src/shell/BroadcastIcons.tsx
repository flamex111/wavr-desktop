/**
 * Crisp monochrome vector silhouette icons for the Broadcast lyric style,
 * inheriting `currentColor` so every icon matches the exact album-colored
 * typography (heart, person, diamond, bed, moon, star, fire, music, clock, etc.).
 */
const ICON_KEY_MAP: Readonly<Record<string, string>> = {
  love: 'heart', heart: 'heart', hearts: 'heart', pyaar: 'heart', pyar: 'heart',
  ishq: 'heart', mohabbat: 'heart', dil: 'heart', jaan: 'heart', 'प्यार': 'heart', 'दिल': 'heart',
  you: 'person', your: 'person', yours: 'person', she: 'person', her: 'person',
  he: 'person', him: 'person', me: 'person', my: 'person', tu: 'person', tera: 'person',
  teri: 'person', tum: 'person', main: 'person',
  earrings: 'diamond', earring: 'diamond', diamond: 'diamond', gold: 'diamond', ring: 'diamond',
  bed: 'bed', sleep: 'bed', sleeping: 'bed', neend: 'bed', dream: 'bed', dreams: 'bed',
  night: 'moon', moon: 'moon', raat: 'moon', chaand: 'moon', chand: 'moon', 'रात': 'moon', 'चाँद': 'moon',
  star: 'star', stars: 'star', sky: 'star', taara: 'star', sitare: 'star', 'तारे': 'star', 'सितारे': 'star',
  fire: 'fire', burn: 'fire', burning: 'fire', flame: 'fire', aag: 'fire', 'आग': 'fire',
  music: 'music', song: 'music', sing: 'music', gaana: 'music', 'गाना': 'music',
  time: 'clock', wait: 'clock', minute: 'clock', waqt: 'clock', samay: 'clock', 'वक्त': 'clock',
  rain: 'drop', tears: 'drop', cry: 'drop', baarish: 'drop', aansu: 'drop', 'बारिश': 'drop',
  eye: 'eye', eyes: 'eye', aankh: 'eye', nazar: 'eye', 'आँखें': 'eye',
  lost: 'cross', gone: 'cross',
};

export function broadcastIconKey(raw: string): string | null {
  const cleaned = raw.trim().replace(/^[^\p{L}\p{M}]+|[^\p{L}\p{M}]+$/gu, '').toLowerCase();
  return ICON_KEY_MAP[cleaned] ?? null;
}

export function BroadcastIcon({ name, size = '0.9em' }: { name: string; size?: string }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'currentColor',
    className: 'inline-block shrink-0 align-[-0.1em]',
    'aria-hidden': true as const,
  };
  switch (name) {
    case 'heart':
      return (
        <svg {...common}>
          <path d="M12 21.35 10.55 20.03C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
        </svg>
      );
    case 'person':
      return (
        <svg {...common}>
          <path d="M12 12a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4Zm0 2.2c-4.4 0-8 2.15-8 4.8V21h16v-2c0-2.65-3.6-4.8-8-4.8Z" />
        </svg>
      );
    case 'diamond':
      return (
        <svg {...common}>
          <path d="M12 2 2 12l10 10 10-10L12 2Z" />
        </svg>
      );
    case 'bed':
      return (
        <svg {...common}>
          <path d="M3 18v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6h-2v-2H5v2H3Zm3-7a2 2 0 0 1 2-2h2.5a1.5 1.5 0 0 1 1.5 1.5V11H6Zm7.5-.5A1.5 1.5 0 0 1 15 9h1.5a2 2 0 0 1 2 2H13.5v-.5Z" />
        </svg>
      );
    case 'moon':
      return (
        <svg {...common}>
          <path d="M14.5 3a9 9 0 1 0 6.5 15.2A7.5 7.5 0 0 1 14.5 3Z" />
        </svg>
      );
    case 'star':
      return (
        <svg {...common}>
          <path d="M12 2.2 14.8 9.2 21.8 12l-7 2.8L12 21.8l-2.8-7-7-2.8 7-2.8L12 2.2Z" />
        </svg>
      );
    case 'fire':
      return (
        <svg {...common}>
          <path d="M13 2s4 3.6 4 8a5 5 0 0 1-10 0c0-2 1-3.8 2.2-5 .1 1.5.8 2.5 1.8 3-.2-2.6.8-4.5 2-6Z" />
        </svg>
      );
    case 'music':
      return (
        <svg {...common}>
          <path d="M12 3v10.55A4 4 0 1 0 14 17V7h5V3h-7Z" />
        </svg>
      );
    case 'clock':
      return (
        <svg {...common}>
          <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm1 11h-5v-2h3V6h2v7Z" />
        </svg>
      );
    case 'drop':
      return (
        <svg {...common}>
          <path d="M12 2.5S6 9.5 6 14a6 6 0 0 0 12 0c0-4.5-6-11.5-6-11.5Z" />
        </svg>
      );
    case 'eye':
      return (
        <svg {...common}>
          <path d="M12 5C6.5 5 2 9.5 1 12c1 2.5 5.5 7 11 7s10-4.5 11-7c-1-2.5-5.5-7-11-7Zm0 11a4 4 0 1 1 4-4 4 4 0 0 1-4 4Z" />
        </svg>
      );
    case 'cross':
    default:
      return (
        <svg {...common}>
          <path d="m18.3 5.7-1.4-1.4L12 9.2 7.1 4.3 5.7 5.7 10.6 10.6 5.7 15.5l1.4 1.4 4.9-4.9 4.9 4.9 1.4-1.4-4.9-4.9 4.9-4.9Z" />
        </svg>
      );
  }
}
