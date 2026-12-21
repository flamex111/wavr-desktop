import { SiDiscord, SiSpotify } from 'react-icons/si';
import { MdOutlineExtension } from 'react-icons/md';
import { config } from '@/config';
import { PageHeader } from '@/components/PageHeader';
import { useDiscord } from '@/extension/useDiscord';
import { useExtension } from '@/extension/useExtension';
import { Glyph, LinkRow } from './SettingsPage';
import { CanvasToggle, SpotifyIntegration } from './IntegrationSettings';
import { settingsUi } from './settingsStyles';

/**
 * Account & Integrations. Spotify is wavr's only login; there is no
 * YouTube/Google account here — catalogue and playback need no sign-in.
 */
export default function AccountSettingsPage() {
  const extension = useExtension();
  const discord = useDiscord();
  const present = extension.state === 'present';
  const discordText =
    discord.state === 'ready' && discord.discord.connected
      ? discord.discord.enabled
        ? 'On'
        : 'Off'
      : discord.state === 'ready' && discord.discord.available
        ? 'Not connected'
        : null;

  return (
    <div className={settingsUi.centered}>
      <PageHeader title="Account & Integrations" back fallback="/settings" />
      <div className={settingsUi.body}>
        <section className={settingsUi.group}>
          <div className={settingsUi.integration}>
            <Glyph Icon={SiSpotify} color="#1ed760" />
            <span className={settingsUi.integrationName}>Spotify</span>
            {present ? <SpotifyIntegration /> : <span className={settingsUi.value}>Needs the extension</span>}
          </div>
          {present && discord.state === 'ready' && discord.discord.available && (
            <LinkRow to="/settings/discord" icon={<Glyph Icon={SiDiscord} color="#5865f2" />} title="Discord" value={discordText} />
          )}
          {!config.desktop && (
            <LinkRow
              to="/extension"
              icon={<Glyph Icon={MdOutlineExtension} color="#636366" />}
              title="wavr Extension"
              value={present ? `v${extension.extension.info.version}` : 'Not installed'}
            />
          )}
        </section>
        <section className={`${settingsUi.group} mt-3 empty:hidden`}>
          <CanvasToggle />
        </section>
        <p className={`${settingsUi.footer} mt-4`}>
          Spotify is the only account wavr uses. Disconnecting clears Spotify's cookies and storage in wavr only —
          nothing else is signed out.
        </p>
      </div>
    </div>
  );
}
