import { describe, expect, it } from 'vitest';
import { themeVarsFromTrio } from './dynamicTheme';

const trio = {
  deep: [0.2, 0.05, 0.05] as [number, number, number],
  prim: [0.7, 0.15, 0.1] as [number, number, number],
  acc: [0.95, 0.4, 0.2] as [number, number, number],
};

describe('themeVarsFromTrio', () => {
  it('dark: accent follows artwork, background stays dark', () => {
    const vars = themeVarsFromTrio(trio, true);
    const [r, g] = vars['--wavr-accent']!;
    expect(r).toBeGreaterThan(g); // red artwork -> red accent
    const bg = vars['--wavr-background']!;
    expect(Math.max(...bg.slice(0, 3))).toBeLessThan(0.35);
    expect(vars['--keyColor']).toEqual(vars['--wavr-accent']);
    // BitChord-PC material: page opaque, dark glass alpha 0x99/255 = 0.6.
    expect(vars['--pageBG']![3]).toBe(1);
    expect(vars['--glassMaterialBackground']![3]).toBe(0.6);
  });

  it('light: background stays pale, accent still artwork-tinted', () => {
    const vars = themeVarsFromTrio(trio, false);
    const bg = vars['--wavr-background']!;
    expect(Math.min(...bg.slice(0, 3))).toBeGreaterThan(0.75);
    expect(vars['--wavr-accent']![0]).toBeGreaterThan(vars['--wavr-accent']![2]);
    // BitChord-PC material: page opaque, light glass alpha 0x8c/255.
    expect(vars['--pageBG']![3]).toBe(1);
    expect(vars['--glassMaterialBackground']![3]).toBe(0.549);
  });
});
