import { Monitor } from 'lucide-react';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { desktop, useDesktopSettings, useSetDesktopSettings } from '@/desktop';
import { useLyricsSettings } from '@/lyrics/settings';
import { Toggle } from './IntegrationSettings';
import { settingsUi } from './settingsStyles';

/** Desktop app window and tray/menu bar behaviour. */
export default function DesktopSettingsPage() {
  const settings = useDesktopSettings();
  const set = useSetDesktopSettings();
  const overlayShadow = useLyricsSettings((s) => s.overlayShadow);
  const setOverlayShadow = useLyricsSettings((s) => s.setOverlayShadow);
  const mac = desktop?.platform === 'darwin';
  const [mirror, setMirror] = useState<boolean | null>(null);
  const [mirrorStatus, setMirrorStatus] = useState<string>('');
  useEffect(() => {
    const read = () =>
      void desktop?.spotifyMirror?.state().then((s) => {
        if (!s) return;
        setMirror(s.enabled);
        setMirrorStatus(
          s.status === 'counting'
            ? 'Counting now — the hidden Spotify player is playing this song.'
            : s.status === 'needs-login'
              ? 'Not counting: sign in to Spotify in wavr first.'
              : s.status === 'error'
                ? `Not counting: ${s.lastError ?? 'Spotify page would not start.'}`
                : s.status === 'loading'
                  ? 'Starting the hidden Spotify player…'
                  : 'Ready: the next play will be mirrored.',
        );
      });
    read();
    const t = setInterval(read, 3000);
    return () => clearInterval(t);
  }, []);

  return (
    <div className={settingsUi.centered}>
      <PageHeader title="Desktop" back fallback="/settings" />
      <div className={settingsUi.body}>
        <section className={settingsUi.group}>
          <Toggle
            label={mac ? 'Keep in Menu Bar When Closed' : 'Keep in System Tray When Closed'}
            detail={
              mac
                ? 'Closing the window keeps the music playing. Quit from the menu bar icon or with ⌘Q.'
                : 'Closing the window keeps the music playing. Quit from the tray icon.'
            }
            icon={<Monitor size={18} />}
            checked={settings.data?.closeToTray ?? true}
            onChange={(on) => set.mutate({ closeToTray: on })}
          />
          <Toggle
            label="Mini Player Lyrics"
            detail="When wavr is minimized, the mini player gets a second part: a separate transparent floating lyrics section. Drag it anywhere; it remembers its place."
            icon={<Monitor size={18} />}
            checked={settings.data?.miniLyrics ?? true}
            onChange={(on) => set.mutate({ miniLyrics: on })}
          />
          <Toggle
            label="Lyrics Overlay Shadow"
            detail="A soft shadow behind the floating lyrics words, so they stay readable over anything on screen. Off for a flat, clean look."
            icon={<Monitor size={18} />}
            checked={overlayShadow}
            onChange={setOverlayShadow}
          />
          <Toggle
            label="Lock Mini Player Place"
            detail="Locks the mini player card and the lyrics section where they are, so they cannot be dragged. You can also lock or unlock from the mini player itself."
            icon={<Monitor size={18} />}
            checked={settings.data?.miniPlaceLocked ?? false}
            onChange={(on) => set.mutate({ miniPlaceLocked: on })}
          />
        </section>
        {desktop?.spotifyMirror && (
          <section className={settingsUi.group}>
            <Toggle
              label="Spotify Background Player"
              detail={`Plays the same song muted in a hidden Spotify web player, so Spotify counts your listening. Same as the Android app. ${mirrorStatus}`}
              icon={<Monitor size={18} />}
              checked={mirror ?? true}
              onChange={(on) => { setMirror(on); void desktop?.spotifyMirror?.setEnabled(on); }}
            />
          </section>
        )}
      </div>
    </div>
  );
}
