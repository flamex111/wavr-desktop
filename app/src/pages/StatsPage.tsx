import { useMemo, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { playList } from '@/components/music/play';
import type { Track } from '@/data/music/types';
import { usePlayer } from '@/state/player';
import { useUi } from '@/state/ui';
import { Artwork } from '@/components/music/Artwork';
import { EmptyState } from '@/components/music/States';
import {
  clearPlayEvents,
  dayTotals,
  formatListening,
  REPLAY_PERIODS,
  summarize,
  usePlayEvents,
  type ReplayPeriod,
} from '@/stats/listeningStats';

const card = [
  'group relative overflow-hidden rounded-[20px] glass-material',
  'border border-white/12 px-5 py-4',
  'shadow-[0_10px_30px_rgba(0,0,0,0.26),inset_0_0.5px_0_rgba(255,255,255,0.2)]',
  'transition-[transform,border-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]',
  'hover:-translate-y-0.5 hover:border-white/22 hover:shadow-[0_14px_36px_rgba(0,0,0,0.34),inset_0_0.5px_0_rgba(255,255,255,0.28)]',
].join(' ');
const panel = [
  'rounded-[22px] glass-material border border-white/12 p-5',
  'shadow-[0_12px_34px_rgba(0,0,0,0.24),inset_0_0.5px_0_rgba(255,255,255,0.16)]',
].join(' ');
const cardLabel = 'type-callout font-medium text-secondary';
const cardValue = 'mt-1.5 text-[28px] leading-tight font-bold tracking-tight text-primary tabular-nums';
const cardMeta = 'mt-1.5 type-footnote text-tertiary';
const sectionTitle = 'type-title-2-emphasized tracking-tight';
const row = 'flex items-center gap-3.5 py-2.5';
const rank = 'w-6 flex-none text-center type-body-emphasized text-tertiary tabular-nums';
const rowMain = 'min-w-0 flex-1';
const rowTitle = 'truncate type-body-emphasized text-primary';
const rowSub = 'truncate type-callout text-secondary';
const rowMeta = 'flex-none text-right type-callout text-secondary tabular-nums';

function playsLabel(plays: number): string {
  return plays === 1 ? '1 play' : `${plays} plays`;
}

/** A ranked row as a queue track (its id may be a YouTube, addon, Spotify or disk id; the engine resolves each). */
function rankedToTrack(track: { videoId: string; title: string; artist: string; artworkUrl: string | null }): Track {
  return {
    videoId: track.videoId,
    title: track.title,
    artists: track.artist ? track.artist.split(', ').map((name) => ({ name, id: null })) : [],
    album: null,
    durationSec: null,
    explicit: false,
    thumbnail: track.artworkUrl,
    index: null,
    plays: null,
    video: false,
  };
}

/**
 * Listening stats + Replay (the phone's Replay basics): total plays/minutes,
 * today and this week at a glance, and the period's top tracks/artists.
 * Everything is recorded and kept on this device only (stats/recorder.ts).
 */
export default function StatsPage() {
  const events = usePlayEvents();
  const [period, setPeriod] = useState<ReplayPeriod>('month');
  const [confirmingClear, setConfirmingClear] = useState(false);

  const now = useMemo(() => new Date(), [events]);
  const summary = useMemo(() => summarize(events, period, now), [events, period, now]);
  const allTime = useMemo(() => summarize(events, 'all', now), [events, now]);
  const today = useMemo(() => dayTotals(events, 0, now), [events, now]);
  const week = useMemo(() => summarize(events, 'week', now), [events, now]);
  const periodLabel = REPLAY_PERIODS.find((p) => p.id === period)?.label ?? '';

  return (
    <>
      <PageHeader title="Stats" />
      <div className="mx-(--body-gutter) pb-12">
        <p className="mt-1 type-body-tall text-secondary">
          Your Replay, counted on this device. A play counts once you have heard half the track or four minutes,
          with a 30-second floor — the same rule as the phone app.
        </p>

        {events.length === 0 ? (
          <EmptyState
            title="Nothing counted yet"
            detail="Play something and your listening will start showing up here — minutes right away, plays once a track clears 30 seconds."
          />
        ) : (
          <>
            <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
              <div className={card}>
                <p className={cardLabel}>Total plays</p>
                <p className={cardValue}>{allTime.totalPlays.toLocaleString()}</p>
                <p className={cardMeta}>
                  {allTime.distinctTracks} tracks · {allTime.distinctArtists} artists
                </p>
              </div>
              <div className={card}>
                <p className={cardLabel}>Listening time</p>
                <p className={cardValue}>{formatListening(allTime.totalSeconds)}</p>
                <p className={cardMeta}>{allTime.minutes.toLocaleString()} minutes all time</p>
              </div>
              <div className={card}>
                <p className={cardLabel}>Today</p>
                <p className={cardValue}>{playsLabel(today.plays)}</p>
                <p className={cardMeta}>{formatListening(today.seconds)} listened</p>
              </div>
              <div className={card}>
                <p className={cardLabel}>This week</p>
                <p className={cardValue}>{playsLabel(week.totalPlays)}</p>
                <p className={cardMeta}>{formatListening(week.totalSeconds)} listened</p>
              </div>
            </div>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <div>
                <h2 className={sectionTitle}>Replay</h2>
                <p className="mt-0.5 type-callout text-secondary">
                  {periodLabel}: {playsLabel(summary.totalPlays)} · {formatListening(summary.totalSeconds)} ·{' '}
                  {summary.distinctTracks} tracks · {summary.distinctArtists} artists
                </p>
              </div>
              <div
                className="ms-auto flex gap-1 rounded-pill border border-white/10 glass-material p-1 shadow-[0_6px_20px_rgba(0,0,0,0.22),inset_0_0.5px_0_rgba(255,255,255,0.14)]"
                role="tablist"
                aria-label="Replay period"
              >
                {REPLAY_PERIODS.map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={period === id}
                    onClick={() => setPeriod(id)}
                    className={`h-8 rounded-pill px-4 type-callout-emphasized transition-[background-color,color,box-shadow,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      period === id
                        ? 'bg-key-bg text-(--wavr-on-accent) shadow-[0_4px_14px_rgba(0,0,0,0.28)]'
                        : 'text-secondary hover:bg-white/8 hover:text-primary'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {summary.topTracks.length === 0 ? (
              <div className={`${panel} mt-5`}>
                <EmptyState title={`No listening ${periodLabel.toLowerCase()}`} detail="Try a longer period above." />
              </div>
            ) : (
              <div className="mt-5 grid gap-5 lg:grid-cols-2">
                <section aria-label="Top tracks" className={panel}>
                  <h3 className={sectionTitle}>Top tracks</h3>
                  <ol className="mt-3 flex flex-col gap-0.5">
                    {summary.topTracks.map((track, i) => (
                      <li key={track.videoId}>
                        <button
                          type="button"
                          className={`${row} w-full cursor-pointer rounded-[14px] px-2.5 text-start transition-[background-color,transform] duration-150 ease-out hover:bg-white/8 active:scale-[0.99]`}
                          aria-label={`Play ${track.title} by ${track.artist}`}
                          onClick={() => {
                            const now = usePlayer.getState().nowPlaying;
                            const alreadyPlaying =
                              now && (now.videoId === track.videoId || now.aliasVideoIds?.includes(track.videoId));
                            if (!alreadyPlaying) {
                              playList(summary.topTracks.map(rankedToTrack), i, {
                                source: { title: 'Replay — Top tracks', type: 'other' },
                              });
                            }
                            useUi.getState().setFullScreen(true);
                          }}
                        >
                          <span className={rank}>{i + 1}</span>
                          <span className="size-11 flex-none overflow-hidden rounded-[10px] shadow-[0_4px_12px_rgba(0,0,0,0.3)] ring-1 ring-white/10">
                            <Artwork src={track.artworkUrl} displayWidth={88} radius="10px" />
                          </span>
                          <span className={rowMain}>
                            <span className={`block ${rowTitle}`}>{track.title}</span>
                            <span className={`block ${rowSub}`}>{track.artist}</span>
                          </span>
                          <span className={rowMeta}>
                            {playsLabel(track.plays)}
                            <br />
                            {formatListening(track.seconds)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ol>
                </section>
                <section aria-label="Top artists" className={panel}>
                  <h3 className={sectionTitle}>Top artists</h3>
                  <ol className="mt-3 flex flex-col gap-0.5">
                    {summary.topArtists.map((artist, i) => (
                      <li
                        key={artist.artist}
                        className={`${row} rounded-[14px] px-2.5 transition-colors duration-150 hover:bg-white/6`}
                      >
                        <span className={rank}>{i + 1}</span>
                        <span className={rowMain}>
                          <span className={`block ${rowTitle}`}>{artist.artist}</span>
                          <span className={`block ${rowSub}`}>
                            {artist.tracks === 1 ? '1 track' : `${artist.tracks} tracks`}
                          </span>
                        </span>
                        <span className={rowMeta}>
                          {playsLabel(artist.plays)}
                          <br />
                          {formatListening(artist.seconds)}
                        </span>
                      </li>
                    ))}
                  </ol>
                </section>
              </div>
            )}

            <div className="mt-8 flex items-center gap-3">
              {confirmingClear ? (
                <>
                  <span className="type-body text-secondary">Delete all listening stats on this device?</span>
                  <button
                    type="button"
                    className="h-8 rounded-pill border border-white/12 bg-red/20 px-4 type-callout-emphasized text-primary transition-colors hover:bg-red/35"
                    onClick={() => {
                      clearPlayEvents();
                      setConfirmingClear(false);
                    }}
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    className="h-8 rounded-pill border border-white/10 glass-material px-4 type-callout-emphasized text-secondary transition-colors hover:text-primary"
                    onClick={() => setConfirmingClear(false)}
                  >
                    Keep
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="h-8 rounded-pill border border-white/10 glass-material px-4 type-callout-emphasized text-secondary shadow-[0_4px_14px_rgba(0,0,0,0.2)] transition-[color,border-color,background-color] duration-150 hover:border-white/20 hover:text-primary"
                  onClick={() => setConfirmingClear(true)}
                >
                  Clear listening stats
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
