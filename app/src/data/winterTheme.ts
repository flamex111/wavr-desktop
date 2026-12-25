import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** Winter theme toggle (phone: Settings, Appearance, Winter theme). */
export const useWinterTheme = create<{ on: boolean; setOn: (on: boolean) => void }>()(
  persist((set) => ({ on: true, setOn: (on) => set({ on }) }), { name: 'wavr:winter-theme', version: 1 }),
);

/** Season ends 5 Jan 2027 whatever the toggle says (phone rule). */
export function inWinterSeason(now = new Date()): boolean {
  return now < new Date(2027, 0, 5);
}

/** 31 Dec 18:00 to 2 Jan 00:00 local: gold confetti instead of snow. */
export function inNewYearWindow(now = new Date()): boolean {
  const start = new Date(now.getFullYear(), 11, 31, 18);
  const end = new Date(now.getFullYear() + 1, 0, 2);
  const janEnd = new Date(now.getFullYear(), 0, 2);
  return now >= start && now < end || now < janEnd && now.getMonth() === 0;
}
