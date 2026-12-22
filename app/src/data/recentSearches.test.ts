// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { clearRecentSearches, loadRecentSearches, recordRecentSearch, removeRecentSearch } from './recentSearches';

describe('recent searches', () => {
  beforeEach(() => localStorage.clear());

  it('keeps newest first, dedupes case-insensitively, and persists', () => {
    recordRecentSearch('Starboy');
    recordRecentSearch('Mood');
    recordRecentSearch(' starboy ');
    expect(loadRecentSearches()).toEqual(['starboy', 'Mood']);
    expect(JSON.parse(localStorage.getItem('wavr:recent-searches') ?? '[]')).toEqual(['starboy', 'Mood']);
  });

  it('ignores fragments, removes one, and clears all', () => {
    recordRecentSearch('s');
    recordRecentSearch('52 Bars');
    recordRecentSearch('Mood');
    expect(removeRecentSearch('mood')).toEqual(['52 Bars']);
    expect(clearRecentSearches()).toEqual([]);
    expect(loadRecentSearches()).toEqual([]);
  });
});
