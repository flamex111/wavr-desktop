import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { resumeSession } from '@/party/listenTogether';
import { startPartySync } from '@/party/partySync';
import { startConnect } from '@/connect/session';
import { useDiscordPresence } from '@/playback/discordPresence';
import { startHistoryReporting } from '@/playback/historyReporting';
import { startLivePresence } from '@/playback/livePresence';
import { startListeningRecorder } from '@/stats/recorder';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { PrefetchLink } from '@/components/PrefetchLink';
import { config } from '@/config';
import { useExtension } from '@/extension/useExtension';
import { isMobileBrowser } from '@/lib/platform';
import { useUi } from '@/state/ui';
import { startConfigSync } from '@/desktopConfigSync';
import { useDesktopPlaybackSync } from '@/desktopPlaybackSync';
import { useKeyboardShortcuts } from './useKeyboardShortcuts';
import { useDynamicAlbumTheme } from './useDynamicAlbumTheme';
import { Banner, bannerButtonClass } from './Banner';
import { MobileTopBar } from './MobileTopBar';
import { PlayerBar } from './PlayerBar';
import { SidePanel } from './SidePanel';
import { Sidebar } from './Sidebar';
import { TopSearchBar } from './TopSearchBar';
import { WindowControls } from './WindowControls';
import { AudioPipelineDialog } from './AudioPipelineDialog';
import { AutomixOverviewDialog } from './AutomixOverviewDialog';
import { SongInfoDialog } from './SongInfoDialog';
import { SoftwareUpdateHost } from './UpdateDialog';
import { Toaster } from '@/components/Toaster';
import { FullScreenPlayer } from './fullScreenLoader';
import { useRouteMemoryAndScroll } from './navigationMemory';
import { WinterOverlay } from './WinterOverlay';

const mobile = isMobileBrowser();

/**
 * The app frame (report §1): glass sidebar, the scrolling page, the floating
 * player pill, the side panel, and the bottom band when there is one.
 */
/** Separate component so phase changes do not re-render the shell or active page. */
function FullScreenHost() {
  const mounted = useUi((s) => s.fullScreenPhase !== 'closed');
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <FullScreenPlayer />
    </Suspense>
  );
}
export function AppShell() {
  const navigate = useNavigate();
  const location = useLocation();
  useKeyboardShortcuts();
  useDynamicAlbumTheme();
  useDiscordPresence();
  // Listen Together: pick a party back up after a reload, and keep the player in step with it.
  useEffect(() => {
    resumeSession();
    return startPartySync();
  }, []);
  // Plays into the account's YouTube Music history (Settings › Share Listening Activity).
  useEffect(() => startHistoryReporting(), []);
  // Counts this tab in the "listening now" figure beside the phone and PC apps.
  useEffect(() => startLivePresence(), []);
  // Local listening stats / Replay: counts plays and minutes on this device only.
  useEffect(() => startListeningRecorder(), []);
  // Desktop app: mirror settings into the user's Music folder config file.
  useEffect(() => startConfigSync(), []);
  // Desktop app: wavr Connect, phones running wavr on this network.
  useEffect(() => startConnect(), []);
  // Desktop app: persist & restore last played track + timestamp (local or YouTube account).
  useDesktopPlaybackSync(navigate);
  const extension = useExtension();
  const bannerDismissed = useUi((s) => s.installBannerDismissed);
  const dismissBanner = useUi((s) => s.dismissInstallBanner);
  const fullScreen = useUi((s) => s.fullScreen);
  const [fullScreenMounted, setFullScreenMounted] = useState(fullScreen);
  if (fullScreen && !fullScreenMounted) setFullScreenMounted(true);
  useEffect(() => { if (!fullScreen) setFullScreenMounted(false); }, [fullScreen]);


  const scrollRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useRouteMemoryAndScroll(scrollRef, contentRef);

  // Scale and dim the underlying page imperatively while the full-screen player or a modal is open.
  const canvasRef = useRef<HTMLDivElement>(null);
  const depthRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const apply = (phase: string, modalDepth: number) => {
      const canvas = canvasRef.current;
      const depth = depthRef.current;
      if (!canvas || !depth) return;
      const pushedBack = phase === 'open' || modalDepth > 0;
      const depthActive = phase !== 'closed' || modalDepth > 0;
      canvas.classList.toggle('bg-black', depthActive);
      depth.style.transition = pushedBack
        ? 'transform 0.48s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.36s ease-out'
        : 'transform 0.42s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.32s ease-out';
      depth.style.transform = pushedBack ? 'translate3d(0, 0, 0) scale(0.92)' : 'translate3d(0, 0, 0) scale(1)';
      depth.style.opacity = pushedBack ? '0.55' : '1';
      depth.style.borderRadius = depthActive ? '22px' : '0px';
    };
    const init = useUi.getState();
    apply(init.fullScreenPhase, init.modalDepth);
    return useUi.subscribe((s, prev) => {
      if (s.fullScreenPhase !== prev.fullScreenPhase || s.modalDepth !== prev.modalDepth) {
        apply(s.fullScreenPhase, s.modalDepth);
      }
    });
  }, []);

  let banner = null;
  if (mobile) {
    banner = (
      <Banner
        title="wavr is better in the app."
        detail="Phone browsers can’t run the wavr extension. The Android app has everything."
        action={
          <a className={bannerButtonClass} href={config.androidAppUrl} target="_blank" rel="noreferrer">
            Get the App
          </a>
        }
      />
    );
  } else if (extension.state === 'missing' && !bannerDismissed) {
    banner = (
      <Banner
        title="Play music with the wavr extension."
        detail="Playback and Spotify need the extension. No YouTube login is used; addons and lyrics work without it."
        action={
          <PrefetchLink className={bannerButtonClass} to="/extension">
            Get the Extension
          </PrefetchLink>
        }
        onDismiss={dismissBanner}
      />
    );
  }

  return (
    <div className="grid h-full grid-rows-[minmax(0,1fr)_auto] bg-page">
      {/* Frameless window drag regions for the desktop app. They flank the
          centred search bar (560px + margins) instead of covering it: an
          Electron drag region swallows clicks even under a no-drag sibling,
          which made the search field dead. A thin strip above the bar
          (which starts at top-3) keeps the middle draggable too. */}
      {config.desktop && (
        <>
          <div
            className="fixed top-0 right-44 left-(--web-navigation-width) z-(--z-web-chrome) h-2.5 cursor-grab active:cursor-grabbing max-sm:hidden"
            data-drag-region
            style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
          />
          <div
            className="fixed top-0 left-(--web-navigation-width) z-(--z-web-chrome) h-14 w-[max(0px,calc((100vw-var(--web-navigation-width)-11rem)/2-300px))] cursor-grab active:cursor-grabbing max-sm:hidden"
            data-drag-region
            style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
          />
          <div
            className="fixed top-0 right-44 z-(--z-web-chrome) h-14 w-[max(0px,calc((100vw-var(--web-navigation-width)-11rem)/2-300px))] cursor-grab active:cursor-grabbing max-sm:hidden"
            data-drag-region
            style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
          />
        </>
      )}
      <WindowControls />
      <TopSearchBar />
      <div ref={canvasRef} className="relative min-h-0 overflow-hidden">
        <div
          ref={depthRef}
          className="absolute inset-0 origin-center overflow-hidden rounded-[18px] bg-page transition-[background-color] duration-1600 [contain:strict]"
          style={{
            transform: 'translate3d(0, 0, 0) scale(1)',
            opacity: 1,
            borderRadius: '0px',
            willChange: 'transform, opacity',
          }}
        >
          <Sidebar />
          <MobileTopBar />
          <main
            ref={scrollRef}
            id="scrollable-page"
            className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain pl-(--web-navigation-width) transition-[padding-left] duration-320 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-[scroll-position,padding-left] [contain:strict] [scrollbar-gutter:stable] data-tint:bg-(--page-tint) data-tint:transition-[padding-left,background-color] data-tint:duration-320 data-tint:ease-[cubic-bezier(0.22,1,0.36,1)] max-sm:pt-(--mobile-top-bar-height) max-sm:pl-0"
          >
            {/* Room for the top search bar, except on Search (its own sticky field) and phones. */}
            {/* @container: page grids reflow by CONTENT width, so expanding
                the sidebar narrows columns instead of squeezing text into
                its neighbour (window breakpoints can't see the sidebar). */}
            <div
              ref={contentRef}
              className={`@container min-h-full min-w-0 pb-[calc(var(--player-pill-height)+var(--player-bottom-offset)+40px)] ${
                location.pathname === '/search' ? '' : 'pt-14 max-sm:pt-0'
              }`}
            >
              <Outlet />
            </div>
          </main>
          {/* Fade page tint out into the app background as it approaches and passes under the sidebar. */}
          <div
            className="pointer-events-none absolute inset-y-0 left-0 z-(--z-default) w-(--web-navigation-width) transition-[width] duration-320 ease-[cubic-bezier(0.22,1,0.36,1)] bg-[linear-gradient(90deg_in_oklab,var(--pageBG)_0%,var(--pageBG)_12%,color-mix(in_oklab,var(--pageBG)_99.0%,transparent)_17.5%,color-mix(in_oklab,var(--pageBG)_96.2%,transparent)_23.0%,color-mix(in_oklab,var(--pageBG)_91.6%,transparent)_28.5%,color-mix(in_oklab,var(--pageBG)_85.4%,transparent)_34.0%,color-mix(in_oklab,var(--pageBG)_77.8%,transparent)_39.5%,color-mix(in_oklab,var(--pageBG)_69.1%,transparent)_45.0%,color-mix(in_oklab,var(--pageBG)_59.8%,transparent)_50.5%,color-mix(in_oklab,var(--pageBG)_50.0%,transparent)_56.0%,color-mix(in_oklab,var(--pageBG)_40.2%,transparent)_61.5%,color-mix(in_oklab,var(--pageBG)_30.9%,transparent)_67.0%,color-mix(in_oklab,var(--pageBG)_22.2%,transparent)_72.5%,color-mix(in_oklab,var(--pageBG)_14.6%,transparent)_78.0%,color-mix(in_oklab,var(--pageBG)_8.4%,transparent)_83.5%,color-mix(in_oklab,var(--pageBG)_3.8%,transparent)_89.0%,color-mix(in_oklab,var(--pageBG)_1.0%,transparent)_94.5%,transparent_100%)] max-sm:hidden"
            aria-hidden="true"
          />
          <SidePanel />
        </div>
        <PlayerBar />
      </div>
      {banner}
      <WinterOverlay />
<FullScreenHost />
      <AudioPipelineDialog />
      <AutomixOverviewDialog />
      <SongInfoDialog />
      {config.desktop && <SoftwareUpdateHost />}
      <Toaster />
    </div>
  );
}








