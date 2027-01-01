/**
 * Cloudflare Turnstile のホスト名判定・サイトキー解決（#49 / #106）。
 *
 * ローカル開発（localhost / 127.0.0.1 / *.localhost）では本番・stg サイトキーが
 * ドメイン不一致（400020）になるため Cloudflare 公式のテストサイトキーへ倒す。
 * stg（`dice-travel-agent-stg.yharuto.dev`）や本番ホスト名では環境変数
 * `NEXT_PUBLIC_TURNSTILE_SITE_KEY` をそのまま使い、未設定・空文字時のみテストキーへフォールバックする。
 */

/** Cloudflare 公式のテスト用サイトキー（常に成功）。ローカル開発の既定値。 */
export const TEST_SITE_KEY = "1x00000000000000000000AA";

/** ローカル開発環境（localhost / 127.0.0.1 / ::1 / *.localhost）かどうかを判定する。 */
export function isLocalHost(hostname: string | undefined): boolean {
  if (!hostname) return false;
  const normalized = hostname.toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "[::1]" ||
    normalized === "::1" ||
    normalized.endsWith(".localhost")
  );
}

/**
 * 実際に使用する Turnstile サイトキーを返す純粋関数。
 * ローカルホストでは設定値に関わらず常にテストキーを返す。
 * stg・本番など非ローカルでは設定値をトリムして採用し、未設定・空文字時のみテストキーへフォールバックする。
 */
export function resolveTurnstileSiteKey(
  hostname: string | undefined,
  configuredSiteKey: string | undefined,
): string {
  if (isLocalHost(hostname)) return TEST_SITE_KEY;
  const trimmed = configuredSiteKey?.trim();
  return trimmed || TEST_SITE_KEY;
}
