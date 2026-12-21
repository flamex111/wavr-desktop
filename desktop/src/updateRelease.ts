/**
 * What an update check reads from GitHub, kept free of Electron so it can be
 * tested on its own: which release is newer than the running app, and which
 * of its installers this machine takes. updates.ts does the fetching,
 * downloading and installing.
 *
 * Releases come from flamex111/wavr-desktop, in two schemes:
 *
 * - Semver tags (`v1.1.0`, `v1.1.1`, ...), the current scheme. The tag and
 *   the app/package version are NOT the same numbers: the first semver
 *   release `v1.1.0` shipped app version `1.11.0` (installer
 *   `wavr-1.11.0-win-x64-setup.exe`). Comparing them directly would make
 *   `v1.1.1` look older than `1.11.0`, so no update would ever be offered.
 *   `releaseVersion` aligns them (see below); each semver release must bump
 *   desktop/package.json to the aligned version (`v1.1.1` -> `1.11.1`) so
 *   the installed copy compares equal to its own tag and is not offered
 *   itself again in a loop, and so the MSI/NSIS version only ever rises.
 * - Legacy `desktop-build-NN` prereleases. The app version could stay the
 *   same between those builds, so a build is newer when its release was
 *   published after this build's commit and points at a different commit.
 *
 * When both schemes offer something, the most recently published wins.
 */

export const UPDATE_REPO = 'flamex111/wavr-desktop';
export const RELEASES_API = `https://api.github.com/repos/${UPDATE_REPO}/releases?per_page=30`;
export const LATEST_RELEASE_API = RELEASES_API;
export const RELEASES_PAGE = `https://github.com/${UPDATE_REPO}/releases`;

/** The installer this machine takes from a release. */
export interface UpdateAsset {
  name: string;
  url: string;
  size: number | null;
  /** SHA-256 GitHub published for the file, without the `sha256:` prefix. */
  sha256: string | null;
}

/** How this copy of the app was installed, which decides the installer it takes. */
export type InstallKind = 'nsis' | 'dmg' | 'appimage' | 'deb';

export interface AvailableUpdate {
  /** Aligned app version the release installs (`v1.1.1` -> `1.11.1`), or `build NN` for legacy prereleases. */
  version: string;
  releaseUrl: string;
  /** The release's Markdown body, shown as "What's new". */
  notes: string | null;
  /** Null when the release has no installer for this machine: the dialog sends the user to the release page. */
  asset: UpdateAsset | null;
}

interface ParsedVersion {
  parts: number[];
  preRelease: boolean;
}

function parseVersion(raw: string): ParsedVersion {
  const value = raw.trim().replace(/^v/i, '');
  const dash = value.indexOf('-');
  const base = dash >= 0 ? value.slice(0, dash) : value;
  return { parts: base.split('.').map((part) => Number.parseInt(part, 10) || 0), preRelease: dash >= 0 };
}

/**
 * Whether [latest] is newer than [current]: numeric and dot-separated, so
 * 1.10 outranks 1.9 and 1.11 equals 1.11.0, and, as on Android, a
 * `-beta` build counts as older than the release with the same numbers.
 */
export function isNewer(latest: string, current: string): boolean {
  const l = parseVersion(latest);
  const c = parseVersion(current);
  for (let i = 0; i < Math.max(l.parts.length, c.parts.length); i++) {
    const a = l.parts[i] ?? 0;
    const b = c.parts[i] ?? 0;
    if (a !== b) return a > b;
  }
  return c.preRelease && !l.preRelease;
}

/** The release asset names CI writes (electron-builder.yml's artifactName), per install kind and CPU. */
function assetPatterns(kind: InstallKind, arch: string): RegExp[] {
  switch (kind) {
    case 'nsis':
      // x64 only; Windows on Arm runs it emulated.
      // wavr's NSIS setup; it installs over both the EXE and MSI installs
      // (installer.nsh removes the old MSI), so no uninstall is needed.
      return [/-win-x64-setup\.exe$/i, /-win-x64\.exe$/i];
    case 'dmg':
      // Apple silicon takes its own build first, and runs the Intel one under Rosetta.
      return arch === 'arm64' ? [/-mac-arm64\.dmg$/i, /-mac-x64\.dmg$/i] : [/-mac-x64\.dmg$/i];
    case 'appimage':
      return arch === 'x64' ? [/-linux-x86_64\.AppImage$/i] : [];
    case 'deb':
      return arch === 'x64' ? [/-linux-amd64\.deb$/i] : [];
  }
}

/** This machine's installer among a release's assets, or null. */
export function pickAsset(assets: unknown, kind: InstallKind, arch: string): UpdateAsset | null {
  if (!Array.isArray(assets)) return null;
  const uploaded = assets.flatMap((raw): UpdateAsset[] => {
    if (!raw || typeof raw !== 'object') return [];
    const asset = raw as Record<string, unknown>;
    if (typeof asset.name !== 'string' || typeof asset.browser_download_url !== 'string') return [];
    if (asset.state !== undefined && asset.state !== 'uploaded') return [];
    const digest = typeof asset.digest === 'string' ? asset.digest.replace(/^sha256:/, '') : null;
    return [
      {
        name: asset.name,
        url: asset.browser_download_url,
        size: typeof asset.size === 'number' ? asset.size : null,
        sha256: digest && /^[0-9a-f]{64}$/i.test(digest) ? digest.toLowerCase() : null,
      },
    ];
  });
  for (const pattern of assetPatterns(kind, arch)) {
    const match = uploaded.find((asset) => pattern.test(asset.name));
    if (match) return match;
  }
  return null;
}

/**
 * The numeric version a release tag names: 'v1.11', 'wavr v1.11' and
 * '1.11.0' all give [1, 11] / [1, 11, 0]. Null when the tag names no number.
 */
export function tagVersion(tag: string): number[] | null {
  const found = tag.match(/\d+(?:\.\d+)*/);
  const numeric = found?.[0];
  return numeric ? numeric.split('.').map((part) => Number.parseInt(part, 10) || 0) : null;
}

/**
 * The app/package version a semver release tag installs, or null when [tag]
 * is not a semver tag. Desktop release tags count `1.1.0`, `1.1.1`, ... while
 * the app version they ship counts `1.11.0`, `1.11.1`, ... (the installer
 * filename carries the app version), so a single-digit minor is aligned by
 * +10: `v1.1.1` -> `1.11.1`, `v1.2.0` -> `1.12.0`. A minor of 10+ is already
 * in app-version numbers (`v1.11.1`, `v1.12`) and is taken as-is, so either
 * scheme compares correctly against `app.getVersion()`.
 */
export function releaseVersion(tag: string): string | null {
  const m = tag.trim().match(/^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/i);
  if (!m) return null;
  const major = Number.parseInt(m[1]!, 10);
  const minor = Number.parseInt(m[2]!, 10);
  const patch = m[3] ? Number.parseInt(m[3], 10) : 0;
  const alignedMinor = minor < 10 ? minor + 10 : minor;
  return `${major}.${alignedMinor}.${patch}${m[4] ? `-${m[4]}` : ''}`;
}

/**
 * Whether [tag] names [version]: the tag's aligned version (see
 * `releaseVersion`) numerically equal to the app version, a missing part
 * counting as zero, so `v1.1.1` is the app's `1.11.1`, the legacy `v1.11`
 * is `1.11.0`, and `v1.1.1` is not `1.11.0`.
 */
export function tagNamesVersion(tag: string, version: string): boolean {
  const aligned = releaseVersion(tag);
  const t = aligned ? tagVersion(aligned) : tagVersion(tag);
  const v = tagVersion(version);
  if (!t || !v) return false;
  for (let i = 0; i < Math.max(t.length, v.length); i++) {
    if ((t[i] ?? 0) !== (v[i] ?? 0)) return false;
  }
  return true;
}

/**
 * The update [release] (GitHub's `releases/latest` answer) offers this app,
 * or null when it isn't newer than [currentVersion] or isn't a usable release.
 */
export function readRelease(release: unknown, currentVersion: string, kind: InstallKind, arch: string): AvailableUpdate | null {
  if (!release || typeof release !== 'object') return null;
  const r = release as Record<string, unknown>;
  if (r.draft === true) return null;
  if (typeof r.tag_name !== 'string' || typeof r.html_url !== 'string') return null;
  const version = releaseVersion(r.tag_name);
  if (!version || !isNewer(version, currentVersion)) return null;
  return {
    version,
    releaseUrl: r.html_url,
    notes: typeof r.body === 'string' && r.body.trim() ? r.body : null,
    asset: pickAsset(r.assets, kind, arch),
  };
}

/** Build number of a `desktop-build-NN` tag, or null. */
export function desktopBuildNumber(tag: string): number | null {
  const m = tag.trim().match(/^desktop-build-(\d+)$/i);
  const digits = m?.[1];
  return digits ? Number.parseInt(digits, 10) : null;
}

/**
 * The update the releases list offers: the newest semver release whose
 * aligned version (see `releaseVersion`) is newer than [currentVersion], or
 * the highest legacy `desktop-build-NN` prerelease published after this
 * build's commit, whichever was published most recently. A release pointing
 * at this build's own commit is never offered back, even if its tag aligns
 * newer than the package version (a release cut before the version bump).
 * Null when nothing is newer.
 */
export function readReleases(
  releases: unknown,
  currentVersion: string,
  currentCommit: string,
  buildDate: string,
  kind: InstallKind,
  arch: string,
): AvailableUpdate | null {
  if (!Array.isArray(releases)) return null;
  const built = buildDate ? Date.parse(buildDate) : NaN;
  const ownCommit = (r: Record<string, unknown>): boolean => {
    const target = typeof r.target_commitish === 'string' ? r.target_commitish : '';
    return Boolean(currentCommit && target && (target === currentCommit || target.startsWith(currentCommit.slice(0, 7))));
  };
  let best: { published: number; semver: boolean; update: AvailableUpdate } | null = null;
  const consider = (published: number, semver: boolean, update: AvailableUpdate) => {
    const at = Number.isNaN(published) ? 0 : published;
    if (!best || at > best.published || (at === best.published && semver && !best.semver)) {
      best = { published: at, semver, update };
    }
  };
  let bestBuild: { build: number; r: Record<string, unknown> } | null = null;
  for (const raw of releases) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    if (r.draft === true || typeof r.tag_name !== 'string' || typeof r.html_url !== 'string') continue;
    const published = typeof r.published_at === 'string' ? Date.parse(r.published_at) : NaN;
    const build = desktopBuildNumber(r.tag_name);
    if (build !== null) {
      if (!bestBuild || build > bestBuild.build) bestBuild = { build, r };
      continue;
    }
    // Semver releases are full releases; a prerelease semver tag is not offered.
    if (r.prerelease === true) continue;
    const version = releaseVersion(r.tag_name);
    if (!version || !isNewer(version, currentVersion) || ownCommit(r)) continue;
    consider(published, true, {
      version,
      releaseUrl: r.html_url,
      notes: typeof r.body === 'string' && r.body.trim() ? r.body : null,
      asset: pickAsset(r.assets, kind, arch),
    });
  }
  if (bestBuild) {
    const { build, r } = bestBuild;
    const published = typeof r.published_at === 'string' ? Date.parse(r.published_at) : NaN;
    const stale =
      ownCommit(r) ||
      (!Number.isNaN(published) && !Number.isNaN(built) && published <= built) ||
      (!currentCommit && Number.isNaN(built));
    if (!stale) {
      consider(published, false, {
        version: `build ${build}`,
        releaseUrl: r.html_url as string,
        notes: typeof r.body === 'string' && r.body.trim() ? r.body : null,
        asset: pickAsset(r.assets, kind, arch),
      });
    }
  }
  // `best` is only assigned inside the `consider` closure, which TS narrows away.
  return (best as { update: AvailableUpdate } | null)?.update ?? null;
}
