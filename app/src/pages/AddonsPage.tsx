import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Dialog, DialogButton, dialogField } from '@/components/Dialog';
import { toast } from '@/state/toast';
import { PageHeader } from '@/components/PageHeader';
import { Select } from '@/components/Select';
import { config } from '@/config';
import { useParty } from '@/party/listenTogether';
import {
  addonName,
  addonsEditor,
  checkHealth,
  DEFAULT_LENGTH_SLACK_SEC,
  duplicateOf,
  ensureAddonsLoaded,
  identifyAddon,
  MAX_LENGTH_SLACK_SEC,
  MIN_LENGTH_SLACK_SEC,
  useAddons,
  type AddonConfig,
  type AddonHealth,
} from '@/addons/store';
import { losslessStatus, verifyLossless } from '@/addons/lossless';
import { desktop, type LosslessProviderId } from '@/desktop';
import { Toggle } from './IntegrationSettings';
import { PlaybackSourceRow } from './PlaybackSourceRow';
import { settingsUi } from './settingsStyles';

/** The phone's "Track length tolerance" slider, as a menu: 0 to 10 seconds. */
const SLACK_CHOICES = Array.from({ length: MAX_LENGTH_SLACK_SEC - MIN_LENGTH_SLACK_SEC + 1 }, (_, i) => {
  const sec = MIN_LENGTH_SLACK_SEC + i;
  return { value: sec, label: `${sec} s${sec === DEFAULT_LENGTH_SLACK_SEC ? ' (default)' : ''}` };
});

/** Addons (the phone's Sources screen, for addons): add, test, order, switch off, pick a quality. */
export default function AddonsPage() {
  const loaded = useAddons((s) => s.loaded);
  const sources = useAddons((s) => s.sources);
  const playFromAddons = useAddons((s) => s.playFromAddons);
  const setPlayFromAddons = useAddons((s) => s.setPlayFromAddons);
  const directSourceStream = useAddons((s) => s.directSourceStream);
  const setDirectSourceStream = useAddons((s) => s.setDirectSourceStream);
  const lengthSlackSec = useAddons((s) => s.lengthSlackSec);
  const setLengthSlackSec = useAddons((s) => s.setLengthSlackSec);
  const inParty = useParty((s) => !!s.code);
  useEffect(() => void ensureAddonsLoaded(), []);

  if (!config.desktop) {
    return (
      <div className={settingsUi.centered}>
        <PageHeader title="Addons" back fallback="/settings" />
        <p className={`${settingsUi.footer} mt-5`}>Addons are available in the wavr desktop app and the Android app.</p>
      </div>
    );
  }

  return (
    <div className={settingsUi.centered}>
      <PageHeader title="Addons" back fallback="/settings" />
      <div className={settingsUi.body}>
        <section className={settingsUi.group}>
          <Toggle
            label="Play From Addons"
            detail="When an addon has a song, play it from there, in the best quality it offers. YouTube Music plays the rest."
            checked={playFromAddons}
            onChange={setPlayFromAddons}
          />
          <PlaybackSourceRow />
          {/* Off for the length of a party, as on the phone: a sync must never wait on an addon. */}
          <Toggle
            label="Direct Source Stream"
            detail={
              inParty
                ? 'Off while you’re in a Listen Together party.'
                : 'Wait for your addons before a song starts, so it plays from one from the first note. Off, a song starts on whichever answers first, and a better copy takes over mid-song.'
            }
            checked={directSourceStream && !inParty}
            onChange={setDirectSourceStream}
            disabled={inParty}
          />
          <div className={settingsUi.integrationPlain}>
            <span className={settingsUi.integrationName}>Track Length Tolerance</span>
            <Select<number>
              value={lengthSlackSec}
              options={SLACK_CHOICES}
              onChange={setLengthSlackSec}
              label="Track length tolerance"
            />
          </div>
        </section>
        <p className={settingsUi.footer}>
          How far an addon’s copy may run from the song’s length and still count as the same recording. Larger accepts more
          matches; smaller is stricter. The default is {DEFAULT_LENGTH_SLACK_SEC} seconds. When a song plays from YouTube, the
          addons keep looking, and a lossless copy, or one clearly better than YouTube’s, takes over. Upgrade Quality and Revert to
          Original in the song’s menu do it by hand.
        </p>

        <h2 className={settingsUi.sectionHeader}>Your Addons</h2>
        <section className={settingsUi.group}>
          <MonochromeRow />
          <LosslessRow provider="tidal" label="Tidal" detail="Built-in lossless · FLAC" />
          <LosslessRow provider="qobuz" label="Qobuz" detail="Built-in hi-res lossless · FLAC" />
          {loaded && sources.map((source, i) => <AddonRow key={source.id} source={source} first={i === 0} last={i === sources.length - 1} />)}
          <AddAddon />
        </section>
        <p className={settingsUi.footer}>
          Monochrome, Tidal and Qobuz lossless are built in and need no addon. Tidal and Qobuz set themselves up silently; if one
          asks for verification, it is a one-time browser check. An addon is a server you host or were given a link to. wavr asks it
          for songs over plain HTTP; no code is downloaded or run. In Auto, your addons are asked first, then the built-in sources,
          before YouTube Music.
        </p>
      </div>
    </div>
  );
}

/** Built-in Monochrome: always present on desktop, on unless Playback Source picks Tidal/Qobuz. */
function MonochromeRow() {
  const playbackSource = useAddons((s) => s.playbackSource);
  const on = playbackSource === 'auto' || playbackSource === 'monochrome';
  const [verifying, setVerifying] = useState(false);
  const verify = async () => {
    setVerifying(true);
    try {
      const r = await desktop?.monochrome?.verify();
      toast(r?.ok ? 'Monochrome verified' : (r?.error ?? 'Monochrome verification did not complete'));
    } finally { setVerifying(false); }
  };
  return (
    <div className={`${settingsUi.row} flex-wrap gap-y-2`}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className={`mt-[7px] size-2 flex-none rounded-full ${on ? 'bg-green' : 'bg-tertiary'}`} aria-hidden />
        <div className={`${settingsUi.rowText} min-w-0`}>
          <span className="truncate">Monochrome</span>
          <span className={`${settingsUi.rowDetail} truncate`}>Built-in lossless · tracks.monochrome.st</span>
          <span className={settingsUi.rowDetail}>{on ? 'On' : 'Off — Playback Source is set to another source'}</span>
        </div>
      </div>
      {desktop?.monochrome && (
        <button type="button" disabled={verifying} onClick={() => void verify()} className="rounded-full border border-white/15 px-3 py-1 text-sm">
          {verifying ? 'Verifying…' : 'Verify'}
        </button>
      )}
    </div>
  );
}

/**
 * Built-in Tidal/Qobuz: on in Auto or when Playback Source picks it. The
 * broker session renews silently; Verify appears only while no session is
 * held, and runs the one-time browser check (or grants silently).
 */
function LosslessRow({ provider, label, detail }: { provider: LosslessProviderId; label: string; detail: string }) {
  const playbackSource = useAddons((s) => s.playbackSource);
  const on = playbackSource === 'auto' || playbackSource === provider;
  const status = useQuery({
    queryKey: ['lossless', 'status'],
    queryFn: losslessStatus,
    staleTime: 30_000,
    refetchInterval: (query) => (query.state.data?.[provider].verified ? false : 15_000),
  });
  const verify = useMutation({
    mutationFn: () => verifyLossless(provider),
    onSuccess: (next) => {
      void status.refetch();
      toast(next?.[provider].verified ? `${label} verified — lossless is on` : `${label} is not verified yet`);
    },
  });
  const held = status.data?.[provider];
  const line = !on
    ? 'Off — Playback Source is set to another source'
    : status.isPending || !held
      ? 'Checking…'
      : held.verified
        ? 'On · Verified'
        : held.captchaRequired
          ? 'Connecting automatically'
          : 'Connecting automatically — it usually sets itself up silently';
  return (
    <div className={`${settingsUi.row} flex-wrap gap-y-2`}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className={`mt-[7px] size-2 flex-none rounded-full ${on && held?.verified ? 'bg-green' : 'bg-tertiary'}`} aria-hidden />
        <div className={`${settingsUi.rowText} min-w-0`}>
          <span className="truncate">{label}</span>
          <span className={`${settingsUi.rowDetail} truncate`}>{detail}</span>
          <span className={settingsUi.rowDetail}>{line}</span>
        </div>
      </div>
      {held && !held.verified && (
        <button
          className="flex-none rounded-full bg-key-bg px-3.5 py-1.5 type-callout-emphasized text-(--wavr-on-accent) disabled:opacity-50"
          disabled={verify.isPending}
          onClick={() => verify.mutate()}
        >
          {verify.isPending ? 'Verifying…' : 'Verify'}
        </button>
      )}
    </div>
  );
}

function healthLine(health: AddonHealth | undefined, pending: boolean): { text: string; tone: string } {
  if (pending || !health) return { text: 'Checking…', tone: 'text-secondary' };
  if (health.kind === 'ok') return { text: health.detail ? `Working · ${health.detail}` : 'Working', tone: 'text-secondary' };
  if (health.kind === 'rejected') return { text: health.reason, tone: 'text-red' };
  return { text: `Not answering: ${health.reason}`, tone: 'text-secondary' };
}

function AddonRow({ source, first, last }: { source: AddonConfig; first: boolean; last: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const health = useQuery({
    queryKey: ['addons', 'health', source.id, source.baseUrl, source.pickedQuality],
    queryFn: () => checkHealth(source),
    staleTime: 60_000,
    enabled: source.enabled,
  });
  const line = source.enabled ? healthLine(health.data, health.isFetching) : { text: 'Off', tone: 'text-secondary' };
  const dot = !source.enabled ? 'bg-tertiary' : health.data?.kind === 'ok' ? 'bg-green' : health.data?.kind === 'rejected' ? 'bg-red' : 'bg-tertiary';
  let host = '';
  try {
    host = new URL(source.baseUrl).host;
  } catch {
    host = source.baseUrl;
  }

  return (
    <div className={`${settingsUi.row} flex-wrap gap-y-2`}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className={`mt-[7px] size-2 flex-none rounded-full ${dot}`} aria-hidden />
        <div className={`${settingsUi.rowText} min-w-0`}>
          <span className="truncate">{addonName(source)}</span>
          <span className={`${settingsUi.rowDetail} truncate`}>{host}</span>
          <span className={`${settingsUi.rowDetail} ${line.tone}`}>{line.text}</span>
          {source.wavrAuth === true && <span className={settingsUi.rowDetail}>Asks for wavr verification</span>}
        </div>
      </div>
      <div className="flex flex-none items-center gap-1.5">
        {source.qualityOptions.length > 1 && (
          <Select<string>
            label={`Quality for ${addonName(source)}`}
            value={source.pickedQuality ?? source.qualityOptions[0]!.value}
            options={source.qualityOptions.map((o) => ({ value: o.value, label: o.label }))}
            onChange={(value) => addonsEditor.setPickedQuality(source.id, value === source.qualityOptions[0]!.value ? null : value)}
          />
        )}
        <button className={iconButton} disabled={first} onClick={() => addonsEditor.move(source.id, -1)} aria-label="Ask it earlier">
          <ChevronUp size={16} />
        </button>
        <button className={iconButton} disabled={last} onClick={() => addonsEditor.move(source.id, 1)} aria-label="Ask it later">
          <ChevronDown size={16} />
        </button>
        <button className={iconButton} onClick={() => setConfirming(true)} aria-label={`Remove ${addonName(source)}`}>
          <Trash2 size={15} />
        </button>
        <input
          type="checkbox"
          className={settingsUi.switch}
          checked={source.enabled}
          onChange={(e) => addonsEditor.setEnabled(source.id, e.currentTarget.checked)}
          aria-label={`Use ${addonName(source)}`}
        />
      </div>
      {confirming && (
        <ConfirmDialog
          title={`Remove ${addonName(source)}?`}
          confirmLabel="Remove"
          onConfirm={() => {
            setConfirming(false);
            addonsEditor.remove(source.id);
          }}
          onCancel={() => setConfirming(false)}
        >
          wavr stops asking it for songs. You can add it again with its URL.
        </ConfirmDialog>
      )}
    </div>
  );
}

const iconButton = 'grid size-7 place-items-center rounded-full text-secondary hover:bg-quaternary disabled:opacity-30 disabled:hover:bg-transparent';

/** The phone's "Add an addon" row: a popup asks for the URL and identifies the addon before saving it. */
function AddAddon() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={`${settingsUi.row} w-full cursor-pointer gap-3 text-start`} onClick={() => setOpen(true)}>
        <span className="grid size-7 flex-none place-items-center rounded-full bg-key-bg text-(--wavr-on-accent)" aria-hidden="true">
          <Plus size={16} strokeWidth={2.4} />
        </span>
        <span className={settingsUi.rowText}>
          <span className="text-key">Add an Addon</span>
          <span className={settingsUi.rowDetail}>Point wavr at an addon server you host or were given a link to</span>
        </span>
      </button>
      {open && <AddAddonDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function AddAddonDialog({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState('');
  const add = useMutation({
    mutationFn: async (raw: string) => {
      const duplicate = duplicateOf(raw);
      if (duplicate) throw new Error(`${addonName(duplicate)} already uses this address`);
      return identifyAddon(raw);
    },
    onSuccess: (source) => {
      addonsEditor.add(source);
      toast(`Added ${addonName(source)}`);
      onClose();
    },
  });
  const submit = () => {
    if (url.trim() && !add.isPending) add.mutate(url.trim());
  };
  return (
    <Dialog
      title="Add an Addon"
      description="Paste the addon’s URL, either its root or its manifest.json. wavr reads what it can search and stream, then asks it for tracks over plain HTTP."
      onClose={onClose}
      onSubmit={submit}
      actions={
        <>
          <DialogButton onClick={onClose}>Cancel</DialogButton>
          <DialogButton tone="primary" type="submit" disabled={!url.trim() || add.isPending}>
            {add.isPending ? 'Checking…' : 'Add'}
          </DialogButton>
        </>
      }
    >
      <div className="flex flex-col gap-1.5">
        <input
          className={dialogField}
          type="url"
          placeholder="https://addon.example.com"
          value={url}
          spellCheck={false}
          autoComplete="off"
          autoFocus
          onChange={(e) => {
            setUrl(e.currentTarget.value);
            add.reset();
          }}
          aria-label="Addon URL"
          aria-invalid={!!add.error}
        />
        {add.error && <span className="type-callout text-red">{add.error.message}</span>}
      </div>
    </Dialog>
  );
}
