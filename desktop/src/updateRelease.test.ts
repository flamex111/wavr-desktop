import { describe, expect, it } from 'vitest';
import { RELEASES_API, desktopBuildNumber, isNewer, pickAsset, readRelease, readReleases, releaseVersion, tagNamesVersion } from './updateRelease';

const asset = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  browser_download_url: `https://github.com/flamex111/wavr-desktop/releases/download/desktop-build-165/${name}`,
  state: 'uploaded',
  size: 100,
  digest: `sha256:${'a'.repeat(64)}`,
  ...extra,
});

const ASSETS = [
  asset('wavr-1.11.0-win-x64-setup.exe'),
  asset('wavr-1.11.0-win-x64.msi'),
  asset('wavr-1.11.0-mac-arm64.dmg'),
  asset('wavr-1.11.0-mac-x64.dmg'),
  asset('wavr-1.11.0-linux-x86_64.AppImage'),
  asset('wavr-1.11.0-linux-amd64.deb'),
  asset('SHA256SUMS'),
];

const release = (extra: Record<string, unknown> = {}) => ({
  tag_name: 'v1.12',
  html_url: 'https://github.com/flamex111/wavr-desktop/releases/tag/desktop-build-165',
  body: '## What’s new\n- Updates',
  draft: false,
  prerelease: false,
  assets: ASSETS,
  ...extra,
});

describe('updateRelease', () => {
  it('reads releases from the wavr repository only', () => {
    expect(RELEASES_API).toBe('https://api.github.com/repos/flamex111/wavr-desktop/releases?per_page=30');
  });

  it('compares versions numerically, padding missing parts', () => {
    expect(isNewer('1.12', '1.11.0')).toBe(true);
    expect(isNewer('1.10', '1.9.0')).toBe(true);
    expect(isNewer('1.11', '1.11.0')).toBe(false);
    expect(isNewer('v1.11.1', '1.11.0')).toBe(true);
    expect(isNewer('1.10', '1.11.0')).toBe(false);
  });

  it('treats a beta as older than the release with the same numbers', () => {
    expect(isNewer('1.12', '1.12.0-beta1')).toBe(true);
    expect(isNewer('1.12-beta2', '1.12.0')).toBe(false);
  });

  it('matches a release tag to the app version by its numbers', () => {
    // The release's tag drops the patch: v1.11 is the app's 1.11.0.
    expect(tagNamesVersion('v1.11', '1.11.0')).toBe(true);
    expect(tagNamesVersion('wavr v1.11', '1.11.0')).toBe(true);
    expect(tagNamesVersion('1.11.0', '1.11.0')).toBe(true);
    expect(tagNamesVersion('v1.11.1', '1.11.0')).toBe(false);
    expect(tagNamesVersion('v1.12', '1.11.0')).toBe(false);
    expect(tagNamesVersion('v1', '1.11.0')).toBe(false);
    // Semver desktop tags align to app versions: v1.1.0 shipped 1.11.0.
    expect(releaseVersion('v1.1.0')).toBe('1.11.0');
    expect(releaseVersion('v1.1.1')).toBe('1.11.1');
    expect(releaseVersion('v1.2.0')).toBe('1.12.0');
    expect(releaseVersion('v1.11.1')).toBe('1.11.1');
    expect(releaseVersion('desktop-build-165')).toBeNull();
    expect(tagNamesVersion('v1.1.0', '1.11.0')).toBe(true);
    expect(tagNamesVersion('v1.1.1', '1.11.1')).toBe(true);
    expect(tagNamesVersion('v1.1.1', '1.11.0')).toBe(false);
    expect(tagNamesVersion('nightly', '1.11.0')).toBe(false);
  });

  it("picks this machine's installer", () => {
    expect(pickAsset(ASSETS, 'nsis', 'x64')?.name).toBe('wavr-1.11.0-win-x64-setup.exe');
    expect(pickAsset(ASSETS, 'nsis', 'arm64')?.name).toBe('wavr-1.11.0-win-x64-setup.exe');
    expect(pickAsset(ASSETS, 'dmg', 'arm64')?.name).toBe('wavr-1.11.0-mac-arm64.dmg');
    expect(pickAsset(ASSETS, 'dmg', 'x64')?.name).toBe('wavr-1.11.0-mac-x64.dmg');
    expect(pickAsset(ASSETS, 'appimage', 'x64')?.name).toBe('wavr-1.11.0-linux-x86_64.AppImage');
    expect(pickAsset(ASSETS, 'deb', 'x64')?.name).toBe('wavr-1.11.0-linux-amd64.deb');
    expect(pickAsset(ASSETS, 'deb', 'arm64')).toBeNull();
  });

  it('lets Apple silicon fall back to the Intel build, but not the other way', () => {
    const intelOnly = ASSETS.filter((a) => !a.name.includes('arm64'));
    expect(pickAsset(intelOnly, 'dmg', 'arm64')?.name).toBe('wavr-1.11.0-mac-x64.dmg');
    const armOnly = ASSETS.filter((a) => !a.name.includes('mac-x64'));
    expect(pickAsset(armOnly, 'dmg', 'x64')).toBeNull();
  });

  it('keeps the published digest and size, and skips assets still uploading', () => {
    expect(pickAsset(ASSETS, 'nsis', 'x64')).toMatchObject({ size: 100, sha256: 'a'.repeat(64) });
    expect(pickAsset([asset('wavr-1.11.0-win-x64-setup.exe', { digest: 'nonsense' })], 'nsis', 'x64')?.sha256).toBeNull();
    expect(pickAsset([asset('wavr-1.11.0-win-x64-setup.exe', { state: 'starter' })], 'nsis', 'x64')).toBeNull();
  });

  it('offers a newer release with its notes and installer', () => {
    expect(readRelease(release(), '1.11.0', 'nsis', 'x64')).toEqual({
      version: '1.12.0',
      releaseUrl: 'https://github.com/flamex111/wavr-desktop/releases/tag/desktop-build-165',
      notes: '## What’s new\n- Updates',
      asset: expect.objectContaining({ name: 'wavr-1.11.0-win-x64-setup.exe' }),
    });
  });

  it('offers nothing for the same or an older version, a draft or a bad answer', () => {
    expect(readRelease(release(), '1.12.0', 'nsis', 'x64')).toBeNull();
    expect(readRelease(release({ tag_name: 'v1.10' }), '1.11.0', 'nsis', 'x64')).toBeNull();
    expect(readRelease(release({ draft: true }), '1.11.0', 'nsis', 'x64')).toBeNull();
    expect(readRelease(release({ tag_name: 'nightly' }), '1.11.0', 'nsis', 'x64')).toBeNull();
    expect(readRelease({ message: 'Not Found' }, '1.11.0', 'nsis', 'x64')).toBeNull();
    expect(readRelease(null, '1.11.0', 'nsis', 'x64')).toBeNull();
  });

  it('still offers a release without an installer for this machine, for its release page', () => {
    const update = readRelease(release({ assets: [] }), '1.11.0', 'nsis', 'x64');
    expect(update?.asset).toBeNull();
    expect(update?.releaseUrl).toContain('flamex111/wavr-desktop');
  });

  it('offers the newest desktop-build prerelease, not this build\'s own', () => {
    const rel = (build: number, commit: string, published: string) => ({
      tag_name: `desktop-build-${build}`,
      html_url: `https://github.com/flamex111/wavr-desktop/releases/tag/desktop-build-${build}`,
      body: 'notes', draft: false, prerelease: true,
      target_commitish: commit, published_at: published, assets: ASSETS,
    });
    const list = [rel(164, 'aaaaaaa', '2026-12-21T15:00:00Z'), rel(165, 'bbbbbbb', '2026-12-22T01:00:00Z'),
      { tag_name: 'v1.1.0', html_url: 'x', draft: false, prerelease: false, target_commitish: 'aaaaaaa', published_at: '2026-12-21T20:00:00Z', assets: ASSETS }];
    expect(desktopBuildNumber('desktop-build-165')).toBe(165);
    const update = readReleases(list, '1.11.0', 'aaaaaaa111', '2026-12-21T14:00:00Z', 'nsis', 'x64');
    expect(update?.version).toBe('build 165');
    expect(update?.asset?.name).toBe('wavr-1.11.0-win-x64-setup.exe');
    // Own release / older published: nothing.
    expect(readReleases(list, '1.11.0', 'bbbbbbb222', '2026-12-22T00:00:00Z', 'nsis', 'x64')).toBeNull();
    expect(readReleases(list, '1.11.0', 'ccccccc', '2026-12-23T00:00:00Z', 'nsis', 'x64')).toBeNull();
  });

  it('offers semver v1.1.1 to app 1.11.0, and not again to the 1.11.1 it installs', () => {
    const semver = (tag: string, published: string, commit = 'ddddddd') => ({
      tag_name: tag,
      html_url: `https://github.com/flamex111/wavr-desktop/releases/tag/${tag}`,
      body: 'notes', draft: false, prerelease: false,
      target_commitish: commit, published_at: published,
      assets: [asset('wavr-1.11.1-win-x64-setup.exe'), asset('wavr-1.11.1-win-x64.msi')],
    });
    const list = [semver('v1.1.1', '2026-12-22T02:00:00Z'), semver('v1.1.0', '2026-12-21T20:00:00Z', 'aaaaaaa')];
    const update = readReleases(list, '1.11.0', 'aaaaaaa111', '2026-12-21T19:00:00Z', 'nsis', 'x64');
    // Aligned version, so the dialog reads 1.11.1 over the installed 1.11.0,
    // and the in-app download is the NSIS setup (installs over MSI/EXE).
    expect(update?.version).toBe('1.11.1');
    expect(update?.asset?.name).toBe('wavr-1.11.1-win-x64-setup.exe');
    // After installing it the app is 1.11.1: its own tag is not re-offered.
    expect(readReleases(list, '1.11.1', 'ddddddd222', '2026-12-22T01:00:00Z', 'nsis', 'x64')).toBeNull();
    // Even if a build forgot the package bump, its own commit is not re-offered.
    expect(readReleases(list, '1.11.0', 'ddddddd222', '2026-12-22T01:00:00Z', 'nsis', 'x64')).toBeNull();
    // The next semver release is offered to 1.11.1.
    const next = [semver('v1.1.2', '2026-12-23T02:00:00Z', 'eeeeeee'), ...list];
    expect(readReleases(next, '1.11.1', 'ddddddd222', '2026-12-22T01:00:00Z', 'nsis', 'x64')?.version).toBe('1.11.2');
    // Drafts and prerelease semver tags are not offered.
    expect(readReleases([{ ...semver('v1.1.2', '2026-12-23T02:00:00Z'), prerelease: true }], '1.11.1', 'ddddddd', '2026-12-22T01:00:00Z', 'nsis', 'x64')).toBeNull();
  });

  it('prefers whichever of semver / legacy desktop-build was published last', () => {
    const semver = {
      tag_name: 'v1.1.1', html_url: 'https://github.com/flamex111/wavr-desktop/releases/tag/v1.1.1',
      body: null, draft: false, prerelease: false, target_commitish: 'ddddddd',
      published_at: '2026-12-22T02:00:00Z', assets: ASSETS,
    };
    const legacy = {
      tag_name: 'desktop-build-166', html_url: 'https://github.com/flamex111/wavr-desktop/releases/tag/desktop-build-166',
      body: null, draft: false, prerelease: true, target_commitish: 'eeeeeee',
      published_at: '2026-12-22T03:00:00Z', assets: ASSETS,
    };
    expect(readReleases([semver, legacy], '1.11.0', 'aaaaaaa', '2026-12-21T00:00:00Z', 'nsis', 'x64')?.version).toBe('build 166');
    expect(readReleases([legacy, { ...semver, published_at: '2026-12-22T04:00:00Z' }], '1.11.0', 'aaaaaaa', '2026-12-21T00:00:00Z', 'nsis', 'x64')?.version).toBe('1.11.1');
  });
});
