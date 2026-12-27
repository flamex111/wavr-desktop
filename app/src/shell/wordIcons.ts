/**
 * Lightweight offline word-to-icon lookup for Visual lyric styles.
 * Covers common English and Hindi/Hinglish lyrical words with zero network calls.
 */
const WORD_ICONS: Readonly<Record<string, string>> = {
  // Love & emotion
  love: '❤️', heart: '💗', hearts: '💗', kiss: '💋', baby: '🫶', darling: '🤍',
  pyaar: '❤️', pyar: '❤️', pyaari: '💖', ishq: '❤️', mohabbat: '❤️', dil: '💗',
  duniya: '🌍', jaan: '❤️', yaad: '💭', yaadein: '💭', cry: '💧', tears: '💧',
  tear: '💧', aansu: '💧', smile: '✨', muskaan: '✨', feel: '💫', soul: '✨',
  // Sky, night & nature
  night: '🌙', nights: '🌙', moon: '🌙', moonlight: '🌙', raat: '🌙', chaand: '🌙', chand: '🌙',
  star: '⭐', stars: '✨', taara: '⭐', sitara: '⭐', sitare: '✨', sky: '🌌',
  aasmaan: '🌌', heaven: '☁️', cloud: '☁️', clouds: '☁️', baadal: '☁️',
  sun: '☀️', sunlight: '☀️', suraj: '☀️', dhoop: '☀️', morning: '🌅', subah: '🌅',
  rain: '🌧️', raining: '🌧️', baarish: '🌧️', barish: '🌧️', storm: '⚡', thunder: '⚡',
  fire: '🔥', flame: '🔥', burn: '🔥', burning: '🔥', aag: '🔥', ocean: '🌊',
  sea: '🌊', waves: '🌊', wave: '🌊', water: '💧', paani: '💧', wind: '🌬️',
  hawa: '🌬️', flower: '🌹', rose: '🌹', roses: '🌹', phool: '🌹', gulab: '🌹',
  // Music & motion
  music: '🎵', song: '🎶', sing: '🎤', singing: '🎤', gaana: '🎶', sangeet: '🎵',
  dance: '💃', dancing: '✨', naach: '✨', run: '💨', running: '💨', fly: '🕊️',
  flying: '🕊️', udna: '🕊️', wings: '🪽', dream: '💭', dreams: '💭', sapna: '💭',
  khwaab: '💭', khwab: '💭', sleep: '😴', neend: '😴',
  // Time, city & life
  time: '⏳', clock: '⏰', wait: '⏳', minute: '⏱️', forever: '♾️', waqt: '⏳',
  samay: '⏳', pal: '✨', life: '🌱', zindagi: '🌱', world: '🌍', home: '🏠',
  ghar: '🏠', road: '🛣️', city: '🌆', shehar: '🌆', car: '🚗', drive: '🚗',
  money: '💸', gold: '✨', crown: '👑', king: '👑', queen: '👑', diamond: '💎',
  eye: '👁️', eyes: '👁️', aankh: '👁️', aankhein: '👁️', nazar: '👁️', light: '💡',
  lights: '💡', roshni: '✨', dark: '🖤', darkness: '🖤', andhera: '🌑',
  shadow: '🌫️', ghost: '👻', angel: '👼', magic: '✨', jaadu: '✨',
  // Devanagari direct matches
  'प्यार': '❤️', 'दिल': '💗', 'रात': '🌙', 'चाँद': '🌙', 'चांद': '🌙',
  'तारे': '✨', 'सितारे': '✨', 'आग': '🔥', 'बारिश': '🌧️', 'सूरज': '☀️',
  'हवा': '🌬️', 'फूल': '🌹', 'गुलाब': '🌹', 'सपना': '💭', 'सपने': '💭',
  'ख्वाब': '💭', 'वक्त': '⏳', 'समय': '⏳', 'ज़िंदगी': '🌱', 'रोशनी': '✨',
  'आँखें': '👁️', 'नज़र': '👁️', 'आसमान': '🌌', 'गाना': '🎶', 'संगीत': '🎵',
};

export function iconForWord(raw: string): string | null {
  const cleaned = raw.trim().replace(/^[^\p{L}\p{M}]+|[^\p{L}\p{M}]+$/gu, '').toLowerCase();
  if (!cleaned) return null;
  return WORD_ICONS[cleaned] ?? null;
}

export function iconForLine(text: string): string {
  const parts = text.trim().split(/\s+/);
  for (const part of parts) {
    const found = iconForWord(part);
    if (found) return found;
  }
  return '🎵';
}
