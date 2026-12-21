import { config } from '@/config';
import { PageHeader } from '@/components/PageHeader';
import { useDiscord, useDiscordEnabled } from '@/extension/useDiscord';
import { DiscordIntegration, DiscordSettings, Toggle } from './IntegrationSettings';
import { settingsUi } from './settingsStyles';

/** Discord rich presence (DiscordScreen on the phone): the account, then how the card reads. */
export default function DiscordSettingsPage() {
  const status = useDiscord();
  const setEnabled = useDiscordEnabled();
  // In the desktop app the Discord app on this PC shows the card by itself,
  // no account needed; connecting one only adds the gateway fallback for
  // when Discord isn't running. The toggle has to be reachable either way.
  const localOnly = config.desktop && status.state === 'ready' && status.discord.available && !status.discord.connected;
  return (
    <div className={settingsUi.centered}>
      <PageHeader title="Discord" back fallback="/settings" />
      <div className={settingsUi.body}>
        <section className={settingsUi.group}>
          <div className={settingsUi.integrationPlain}>
            <span className={settingsUi.integrationName}>Account</span>
            <DiscordIntegration />
          </div>
        </section>
        {status.state === 'ready' && !status.discord.connected && (
          <p className={settingsUi.footer}>
            {config.desktop
              ? 'With the Discord app running on this PC, your card shows by itself — no account needed. Connect only adds a fallback for when Discord is closed: it opens discord.com in a wavr window and reads your session there, once you’re signed in.'
              : 'Connect opens a page from the extension that reads your Discord session from a discord.com tab. The web player never sees it.'}{' '}
            This uses your account’s own token, which Discord’s terms don’t allow.
          </p>
        )}
        {localOnly && (
          <>
            <h2 className={settingsUi.sectionHeader}>Presence</h2>
            <section className={settingsUi.group}>
              <Toggle
                label="Show what you’re playing"
                detail="Through the Discord app on this PC"
                checked={status.discord.enabled}
                onChange={(v) => setEnabled.mutate(v)}
              />
            </section>
          </>
        )}
        {status.state === 'ready' && status.discord.connected && (
          <>
            <h2 className={settingsUi.sectionHeader}>Presence</h2>
            <DiscordSettings />
          </>
        )}
      </div>
    </div>
  );
}
