import { useMemo, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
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

const card = 'rounded-2xl bg-tertiary px-4 py-3.5';
const cardLabel = 'type-callout text-secondary';
const cardValue = 'mt-0.5 type-title-2-emphasized tabular-nums';
const sectionTitle = 'type-title-2-emphasized';
const row = 'flex items-center gap-3 py-2';
const rank = 'w-6 flex-none text-center type-body-emphasized text-secondary tabular-nums';
const rowMain = 'min-w-0 flex-1';
const rowTitle = 'truncate type-body-emphasized';
const rowSub = 'truncate type-callout text-secondary';
const rowMeta = 'flex-none text-right type-callout text-secondary tabular-nums';

function playsLabel(plays: number): string {
  return plays === 1 ? '1 play' : `${plays} plays`;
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
            <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className={card}>
                <p className={cardLabel}>Total plays</p>
                <p className={cardValue}>{allTime.totalPlays.toLocaleString()}</p>
                <p className={cardLabel}>
                  {allTime.distinctTracks} tracks · {allTime.distinctArtists} artists
                </p>
              </div>
              <div className={card}>
                <p className={cardLabel}>Listening time</p>
                <p className={cardValue}>{formatListening(allTime.totalSeconds)}</p>
                <p className={cardLabel}>{allTime.minutes.toLocaleString()} minutes all time</p>
              </div>
              <div className={card}>
                <p className={cardLabel}>Today</p>
                <p className={cardValue}>{playsLabel(today.plays)}</p>
                <p className={cardLabel}>{formatListening(today.seconds)} listened</p>
              </div>
              <div className={card}>
                <p className={cardLabel}>This week</p>
                <p className={cardValue}>{playsLabel(week.totalPlays)}</p>
                <p className={cardLabel}>{formatListening(week.totalSeconds)} listened</p>
              </div>
            </div>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <h2 className={sectionTitle}>Replay</h2>
              <div className="ms-auto flex gap-1.5" role="tablist" aria-label="Replay period">
                {REPLAY_PERIODS.map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={period === id}
                    onClick={() => setPeriod(id)}
                    className={`h-8 rounded-pill px-3.5 type-body-emphasized transition-colors ${
                      period === id
                        ? 'bg-key-bg text-(--wavr-on-accent)'
                        : 'bg-tertiary text-primary hover:bg-quinary'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <p className="mt-1 type-body-tall text-secondary">
              {periodLabel}: {playsLabel(summary.totalPlays)} · {formatListening(summary.totalSeconds)} ·{' '}
              {summary.distinctTracks} tracks · {summary.distinctArtists} artists
            </p>

            {summary.topTracks.length === 0 ? (
              <EmptyState title={`No listening ${periodLabel.toLowerCase()}`} detail="Try a longer period above." />
            ) : (
              <div className="mt-4 grid gap-x-10 lg:grid-cols-2">
                <section aria-label="Top tracks">
                  <h3 className={sectionTitle}>Top tracks</h3>
                  <ol className="mt-2">
                    {summary.topTracks.map((track, i) => (
                      <li key={track.videoId} className={row}>
                        <span className={rank}>{i + 1}</span>
                        <span className="size-11 flex-none overflow-hidden rounded-[8px]">
                          <Artwork src={track.artworkUrl} displayWidth={88} radius="8px" />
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
                      </li>
                    ))}
                  </ol>
                </section>
                <section aria-label="Top artists" className="mt-8 lg:mt-0">
                  <h3 className={sectionTitle}>Top artists</h3>
                  <ol className="mt-2">
                    {summary.topArtists.map((artist, i) => (
                      <li key={artist.artist} className={row}>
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

            <div className="mt-10 flex items-center gap-3">
              {confirmingClear ? (
                <>
                  <span className="type-body text-secondary">Delete all listening stats on this device?</span>
                  <button
                    type="button"
                    className="h-8 rounded-pill bg-tertiary px-3.5 type-body-emphasized text-primary hover:bg-quinary"
                    onClick={() => {
                      clearPlayEvents();
                      setConfirmingClear(false);
                    }}
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    className="h-8 rounded-pill px-3.5 type-body-emphasized text-secondary hover:bg-quinary"
                    onClick={() => setConfirmingClear(false)}
                  >
                    Keep
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="h-8 rounded-pill px-3.5 type-body-emphasized text-secondary hover:bg-quinary"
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
