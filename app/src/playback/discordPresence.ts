import { useEffect } from 'react';
import type { DiscordNowPlaying } from '@wavr/shared/bridge';
import { config } from '@/config';
import { desktop } from '@/desktop';
import { getBridge } from '@/extension/bridge';
import { useDiscord, useDiscordOptions } from '@/extension/useDiscord';
import { sizedArtwork } from '@/lib/artwork';
import { getAudio, usePlayer } from '@/state/player';
import { getActiveExclusivePlayheadSec } from '@/playback/exclusiveTransport';
import { discordAudioQualityLine } from '@/shell/discordQuality';

/**
 * Tells the extension what's playing, for the Discord card (prompt §7.2).
 * The same moments PlaybackService pushes on:
 * - a track change, or playback resuming: a new presence;
 * - a seek: new timestamps, since Discord draws the bar from them itself;
 * - a pause: the card comes down, or Discord would count on through a stopped song;
 * - a change to the card's options.
 * A buffering stall and the gap while the next track loads are not pauses.
 * Nothing in between: the countdown is Discord's own arithmetic.
 */

/** Discord draws the sleeve at about 96 dp; 480 px covers it on any density (DiscordRPC.ART_PX). */
const ART_PX = 480;

function nowPlaying(): DiscordNowPlaying | null {
  const { nowPlaying: np, queue, index } = usePlayer.getState();
  const audio = getAudio();
  if (!np) return null;
  const durationSec = audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : np.durationSec;
  const sec = getActiveExclusivePlayheadSec() ?? audio?.currentTime ?? 0;
  return {
    videoId: np.videoId,
    spotifyId: np.spotifyId ?? queue[index]?.track.spotifyId ?? null,
    title: np.title,
    artist: np.artist,
    album: queue[index]?.track.album?.name ?? null,
    artworkUrl: np.artworkUrl ? sizedArtwork(np.artworkUrl, ART_PX) : null,
    positionMs: Math.round(sec * 1000),
    durationMs: Math.round(durationSec * 1000),
    playbackRate: audio?.playbackRate || 1,
    // Read off the decoder's figures at the moment of the push, so an upgrade
    // that lands mid-track is described as what is now playing. Null for
    // ordinary lossy streams, and when "Show audio quality" is off; the
    // extension puts it on the card as-is.
    audioQuality: useDiscordOptions.getState().showAudioQuality ? discordAudioQualityLine(np.stream) : null,
  };
}

export function startPublisher(): () => void {
  /** What was last sent: a track (and the moment it was pushed for), or a clear. */
  let sent: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retries = 0;
  /** A push asked to be fresh (a seek, a resume) and not yet sent: a seek buffers before it plays again. */
  let forced = false;
  /**
   * Discord's real Spotify card is up (the mirror page is playing as the
   * active Spotify device). While it is, and the Spotify card is chosen
   * (the default), the wavr card stays down. With the wavr card chosen
   * it publishes beside the Spotify card: the card choice never stops
   * counting. The main process enforces the same rule; this poll is
   * what clears the wavr card promptly when the page lands and brings
   * the fallback back promptly when the Spotify card goes down.
   */
  let spotifyCardActive = false;

  const publish = () => {
    const { status } = usePlayer.getState();
    const options = useDiscordOptions.getState().options;
    const bridge = getBridge();
    if (!bridge) return;
    if (status === 'paused' || status === 'idle' || status === 'error') {
      if (sent === 'clear') return;
      // Grace: a transient paused/idle flip (source swap, mirror
      // re-assert) must not take the card down and put it back. Only a
      // pause that is still true after the grace clears it.
      clearTimeout(timer);
      timer = setTimeout(() => {
        const now = usePlayer.getState().status;
        if (now !== 'paused' && now !== 'idle' && now !== 'error') return;
        if (sent === 'clear') return;
        sent = 'clear';
        void bridge.call('discord.presence', { track: null, options }).catch(() => (sent = null));
      }, 8_000);
      return;
    }
    if (status !== 'playing') return; // loading or buffering: wait for the music
    if (options.spotifyCard !== false && spotifyCardActive) {
      if (sent === 'spotify') return;
      sent = 'spotify';
      void bridge.call('discord.presence', { track: null, options }).catch(() => (sent = null));
      return;
    }
    const track = nowPlaying();
    if (!track) return;
    // The quality is part of the identity: a lossless upgrade of the same
    // track is a different card, and the phone republishes for it too.
    const key = `${track.videoId}|${track.spotifyId ?? ''}|${track.audioQuality ?? ''}|${JSON.stringify(options)}`;
    if (!forced && sent === key) return;
    forced = false;
    sent = key;
    void bridge
      .call('discord.presence', { track, options }, { timeoutMs: 30_000 })
      .then(() => (retries = 0))
      .catch(() => {
        // A failed push used to stay down until the next track/status
        // change. Retry the same card a few times; the gateway itself
        // replays it across reconnects once it has it.
        sent = null;
        if (retries++ < 3) {
          clearTimeout(timer);
          timer = setTimeout(publish, 5_000);
        }
      });
  };
  // Status flips in bursts (loading → buffering → playing); answer the last one,
  // keeping any forced push from earlier in the burst.
  const soon = (force = false) => {
    if (force) forced = true;
    clearTimeout(timer);
    timer = setTimeout(publish, 400);
  };

  let audio: HTMLMediaElement | null = null;
  const onSeeked = () => soon(true);
  const bindAudio = () => {
    audio?.removeEventListener('seeked', onSeeked);
    audio = getAudio();
    audio?.addEventListener('seeked', onSeeked);
  };
  bindAudio();

  const offPlayer = usePlayer.subscribe((state, before) => {
    // The decks are made on the first play, and a crossfade swaps them: follow the element, not the counter.
    if (getAudio() !== audio) bindAudio();
    if (state.nowPlaying?.videoId !== before.nowPlaying?.videoId || state.status !== before.status) {
      // Resuming after a pause is a fresh push: the old timestamps are stale.
      soon(before.status === 'paused' && state.status === 'playing');
    } else if (state.nowPlaying?.stream !== before.nowPlaying?.stream) {
      // The same track at a new quality (an upgrade or its fallback): the card
      // has to say so, and only the stream figures changed.
      soon();
    }
  });
  const offOptions = useDiscordOptions.subscribe(() => soon());
  // Watch the mirror land / lose the slot. Counting is the main
  // process's word that the page really plays as the active device.
  const mirrorPoll = setInterval(() => {
    const mirror = desktop?.spotifyMirror;
    if (!mirror) return;
    void mirror
      .state()
      .then((snap) => {
        const active = !!snap && snap.status === 'counting' && snap.landed && snap.pageActive !== false && !snap.pagePaused;
        if (active === spotifyCardActive) return;
        spotifyCardActive = active;
        soon(true);
      })
      .catch(() => undefined);
  }, 2_000);
  soon(true);
  // Republish every 30 s while playing: Discord opened mid-song (or a
  // dropped RPC pipe) gets the card without waiting for the next track.
  const republish = setInterval(() => {
    if (usePlayer.getState().status === 'playing') soon(true);
  }, 30_000);

  return () => {
    clearInterval(republish);
    clearInterval(mirrorPoll);
    clearTimeout(timer);
    offPlayer();
    offOptions();
    audio?.removeEventListener('seeked', onSeeked);
  };
}

/**
 * Mounted once in the shell. On the website the gateway needs a connected
 * account with presence on. In the desktop app the local Discord app is
 * asked first and needs no account, so the publisher always runs there and
 * the main process decides (RPC, gateway fallback, or off) — gating on
 * "connected" here meant the RPC was never even tried until a gateway
 * account existed, and the card never showed.
 */
export function useDiscordPresence(): void {
  const status = useDiscord();
  const gatewayActive =
    status.state === 'ready' && status.discord.available && status.discord.connected && status.discord.enabled;
  const active = config.desktop || gatewayActive;
  useEffect(() => (active ? startPublisher() : undefined), [active]);
}
