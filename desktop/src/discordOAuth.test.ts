import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openExternal: vi.fn() },
}));

const { authorizeUrl, DISCORD_REDIRECT_URI, DISCORD_SCOPES, parseTokenResponse, pkcePair } = await import('./discordOAuth');
const { DISCORD_APP_ID } = await import('./discordRpc');

describe('discord oauth', () => {
  it('pkce challenge is the sha256 of the verifier', () => {
    const { verifier, challenge } = pkcePair();
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(verifier.length).toBeGreaterThanOrEqual(43);
  });

  it('authorise url carries wavr app, redirect, scopes and pkce', () => {
    const url = new URL(authorizeUrl('state-1', 'challenge-1'));
    expect(url.origin + url.pathname).toBe('https://discord.com/oauth2/authorize');
    expect(url.searchParams.get('client_id')).toBe(DISCORD_APP_ID);
    expect(url.searchParams.get('redirect_uri')).toBe(DISCORD_REDIRECT_URI);
    expect(url.searchParams.get('scope')).toBe(DISCORD_SCOPES);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-1');
    expect(url.searchParams.get('state')).toBe('state-1');
  });

  it('parses a bearer token response and keeps the old refresh token', () => {
    const tokens = parseTokenResponse(
      { access_token: 'a', token_type: 'Bearer', expires_in: 604800, scope: DISCORD_SCOPES },
      'old-refresh',
      1_000,
    );
    expect(tokens).toEqual({
      accessToken: 'a',
      refreshToken: 'old-refresh',
      expiresAt: 1_000 + 604_800_000,
      scope: DISCORD_SCOPES,
    });
  });

  it('refuses a response without the presence scope', () => {
    expect(() =>
      parseTokenResponse({ access_token: 'a', refresh_token: 'r', token_type: 'Bearer', expires_in: 60, scope: 'openid' }),
    ).toThrow(/presence scope/);
  });
});
