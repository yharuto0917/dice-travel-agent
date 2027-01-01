-- TabiDice Harness ベースライン計測集計 SQL (#112 / #109)
-- 実行例 (stg):
--   pnpm --filter @repo/api exec wrangler d1 execute DB --env staging --remote --file ../../scripts/harness-baseline-summary.sql

-- 1. セッション役割 × モデル別の集計
SELECT
  session_role,
  model,
  COUNT(*) AS calls,
  SUM(input_tokens) AS total_input_tokens,
  SUM(output_tokens) AS total_output_tokens,
  SUM(reasoning_tokens) AS total_reasoning_tokens,
  SUM(cache_read_tokens) AS total_cache_read_tokens,
  ROUND(SUM(estimated_cost_usd), 6) AS total_cost_usd,
  ROUND(AVG(latency_ms), 1) AS avg_latency_ms,
  SUM(CASE WHEN stop_reason IN ('error', 'length', 'aborted') THEN 1 ELSE 0 END) AS abnormal_stops
FROM llm_calls
GROUP BY session_role, model
ORDER BY session_role, total_cost_usd DESC;

-- 2. 計画単位の集計（直近 20 計画）
SELECT
  plan_id,
  session_role,
  COUNT(*) AS calls,
  SUM(input_tokens + output_tokens) AS total_tokens,
  ROUND(SUM(estimated_cost_usd), 6) AS total_cost_usd,
  SUM(latency_ms) AS total_latency_ms,
  MIN(created_at) AS started_at,
  MAX(created_at) AS finished_at
FROM llm_calls
GROUP BY plan_id, session_role
ORDER BY finished_at DESC
LIMIT 20;
