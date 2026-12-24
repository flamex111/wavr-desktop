import type { BackdropTrio, Vec3 } from './meshPalette';

/**
 * Dynamic album-art theme (like the phone): when a song plays, the whole
 * app tint follows the cover — accent, glass, borders and background wash
 * take the artwork's colours; text stays on the base theme for legibility.
 * Values are derived from the same BackdropTrio the full-screen mesh uses.
 */

type Rgba = [number, number, number, number];

function mix(a: Vec3, b: Vec3, k: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}
function scale(v: Vec3, k: number): Vec3 {
  return [Math.min(1, v[0] * k), Math.min(1, v[1] * k), Math.min(1, v[2] * k)];
}
function rgba(v: Vec3, a = 1): Rgba {
  return [v[0], v[1], v[2], a];
}
function css([r, g, b, a]: Rgba): string {
  const c = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 255);
  return a >= 1 ? `rgb(${c(r)} ${c(g)} ${c(b)})` : `rgb(${c(r)} ${c(g)} ${c(b)} / ${a})`;
}
function parseCss(value: string): Rgba | null {
  const hex = value.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, hex[2] ? parseInt(hex[2], 16) / 255 : 1];
  }
  const m = value.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const parts = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.some(Number.isNaN)) return null;
  return [parts[0]! / 255, parts[1]! / 255, parts[2]! / 255, parts[3] ?? 1];
}

/** CSS variables for a trio; dark keeps the black-fabric base, light stays pale. */
export function themeVarsFromTrio(trio: BackdropTrio, dark: boolean): Record<string, Rgba> {
  const { deep, prim, acc } = trio;
  if (dark) {
    const bg = mix([0.012, 0.02, 0.027], deep, 0.55);
    const surface = mix(bg, prim, 0.22);
    const raised = mix(bg, prim, 0.38);
    const accent = scale(mix(acc, [1, 1, 1], 0.18), 1.05);
    const bright = mix(accent, [1, 1, 1], 0.35);
    return {
      // Album art tints the window, but the page stays opaque: the desktop
      // wallpaper must never show through the glass.
      '--wavr-background': rgba(bg),
      '--pageBG': rgba(bg),
      '--wavr-background-elevated': rgba(surface, 0.48),
      '--wavr-surface': rgba(surface, 0.42),
      '--shelfBG': rgba(surface, 0.40),
      '--footerBg': rgba(surface, 0.46),
      '--wavr-surface-elevated': rgba(raised, 0.50),
      '--opaqueShelfBG': rgba(raised, 0.88),
      '--wavr-glass-background': rgba(mix(bg, prim, 0.3), 0.6),
      '--glassMaterialBackground': rgba(mix(bg, prim, 0.3), 0.6),
      '--menuMaterialBackground': rgba(mix(bg, prim, 0.35), 0.56),
      '--wavr-glass-border': rgba(accent, 0.28),
      '--vibrantDivider': rgba(accent, 0.28),
      '--wavr-divider': rgba(mix(bg, prim, 0.45)),
      '--labelDivider': rgba(mix(bg, prim, 0.45)),
      '--wavr-accent': rgba(accent),
      '--keyColor': rgba(accent),
      '--keyColorBG': rgba(accent),
      '--systemBlue': rgba(accent),
      '--wavr-accent-bright': rgba(bright),
      '--keyColor-rollover': rgba(bright),
      '--glassMaterialInnerStroke': rgba(bright),
      '--containerInnerStroke': rgba(bright),
      '--wavr-accent-muted': rgba(accent, 0.16),
      '--selectionColor': rgba(accent, 0.16),
      '--systemQuaternary': rgba(accent, 0.16),
      '--tracklistHoverColor': rgba(accent, 0.1),
      '--navSidebarSelectedState': rgba(accent, 0.14),
      '--wavr-pill-background': rgba(surface, 0.35),
      '--segmentedControlBG': rgba(surface, 0.35),
      '--genericJoeColor': rgba(surface, 0.35),
      '--systemQuinary': rgba(surface, 0.35),
      '--wavr-pill-active-background': rgba(raised, 0.55),
      '--segmentedControlSelectedBG': rgba(raised, 0.55),
      '--button-pill-background-color': rgba(accent),
      '--searchBarBorderColor': rgba(mix(bg, prim, 0.5)),
      '--systemSecondary': rgba(mix(accent, [0.85, 0.88, 0.92], 0.45)),
      '--wavr-text-secondary': rgba(mix(accent, [0.85, 0.88, 0.92], 0.45)),
    };
  }
  const bg = mix([0.93, 0.95, 0.97], prim, 0.16);
  const surface = mix([0.97, 0.98, 0.99], prim, 0.08);
  const accent = scale(mix(prim, acc, 0.5), 0.72);
  const bright = scale(accent, 1.25);
  return {
    // Light mode too: opaque page, frosted glass over it.
    '--wavr-background': rgba(bg),
    '--pageBG': rgba(bg),
    '--wavr-background-elevated': rgba(surface, 0.52),
    '--wavr-surface': rgba(surface, 0.46),
    '--shelfBG': rgba(surface, 0.44),
    '--footerBg': rgba(surface, 0.50),
    '--wavr-glass-background': rgba(mix(bg, prim, 0.12), 0.549),
    '--glassMaterialBackground': rgba(mix(bg, prim, 0.12), 0.549),
    '--wavr-glass-border': rgba(accent, 0.3),
    '--vibrantDivider': rgba(accent, 0.3),
    '--wavr-divider': rgba(mix(bg, prim, 0.3)),
    '--labelDivider': rgba(mix(bg, prim, 0.3)),
    '--wavr-accent': rgba(accent),
    '--keyColor': rgba(accent),
    '--keyColorBG': rgba(accent),
    '--systemBlue': rgba(accent),
    '--wavr-accent-bright': rgba(bright),
    '--keyColor-rollover': rgba(bright),
    '--glassMaterialInnerStroke': rgba(accent),
    '--containerInnerStroke': rgba(accent),
    '--wavr-accent-muted': rgba(accent, 0.14),
    '--selectionColor': rgba(accent, 0.14),
    '--systemQuaternary': rgba(accent, 0.14),
    '--tracklistHoverColor': rgba(accent, 0.09),
    '--navSidebarSelectedState': rgba(accent, 0.12),
    '--button-pill-background-color': rgba(accent),
    '--searchBarBorderColor': rgba(mix(bg, prim, 0.35)),
  };
}

let current: Record<string, Rgba> = {};
let raf = 0;

/** Animate the inline theme vars to `target` (null = back to base theme). */
export function applyDynamicTheme(target: Record<string, Rgba> | null, durationMs = 1600): void {
  const root = document.documentElement;
  cancelAnimationFrame(raf);
  const keys = new Set([...Object.keys(current), ...Object.keys(target ?? {})]);
  const from: Record<string, Rgba> = {};
  const to: Record<string, Rgba> = {};
  // Base (stylesheet) values: read with inline vars temporarily removed.
  const inline = new Map<string, string>();
  for (const key of keys) {
    inline.set(key, root.style.getPropertyValue(key));
    root.style.removeProperty(key);
  }
  const baseStyle = getComputedStyle(root);
  for (const key of keys) {
    const base = parseCss(baseStyle.getPropertyValue(key).trim());
    from[key] = current[key] ?? base ?? [0, 0, 0, 1];
    // Reverting: fade to the stylesheet value (inline removed at the end).
    to[key] = target?.[key] ?? base ?? from[key]!;
    const prev = inline.get(key);
    if (prev) root.style.setProperty(key, prev);
  }
  const start = performance.now();
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / durationMs);
    const e = 1 - Math.pow(1 - t, 3);
    const next: Record<string, Rgba> = {};
    for (const key of keys) {
      const a = from[key]!;
      const b = to[key]!;
      next[key] = [
        a[0] + (b[0] - a[0]) * e,
        a[1] + (b[1] - a[1]) * e,
        a[2] + (b[2] - a[2]) * e,
        a[3] + (b[3] - a[3]) * e,
      ];
      root.style.setProperty(key, css(next[key]!));
    }
    current = next;
    if (t < 1) {
      raf = requestAnimationFrame(step);
    } else if (!target) {
      for (const key of keys) root.style.removeProperty(key);
      current = {};
    }
  };
  raf = requestAnimationFrame(step);
}
