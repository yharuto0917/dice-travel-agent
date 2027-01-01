# TabiDice Harness v0.5.x ベースライン計測レポート（#112）

> **計測ステータス**: 計測シナリオ・集計 SQL・記録テンプレート確定済み（`staging` へ #109 `llm_calls` マイグレーション反映後に stg 実測値を記録して #94 KPI を確定する）。

## 1. 目的

Pi 基盤（`PiHarness` + 統合 DO `TravelAgent`）への移行前（v0.5.x）における計画生成・チャットの **トークン消費・コスト・レイテンシ・fallback 発火率・品質** を定量記録し、Phase H2〜H4 の前後比較およびロードマップ（#94）の KPI 確定基準とする。

## 2. 計測シナリオ（H3-2 / #128 暫定サブセット）

### 2.1 計画生成（5 ケース）

| ID | 目的地 | 泊数 | テーマ / 条件 | 検証ポイント |
|---|---|---|---|---|
| `P-01` | 京都府（`26`） | 0 泊（日帰り） | 歴史・寺社、予算 1.5 万円、東京発 | 最短生成・移動時間妥当性 |
| `P-02` | 北海道（`01`） | 1 泊 2 日 | グルメ・自然、予算 6 万円、東京発 | 宿泊施設検索・広域移動の妥当性 |
| `P-03` | 石川県（`17`） | 2 泊 3 日 | 温泉・美術・食べ歩き、予算 8 万円、大阪発 | 複数日の一貫性・ツール重複排除 |
| `P-04` | 沖縄県（`47`） | 2 泊 3 日 | 海・アクティビティ、家族旅行、予算 12 万円、福岡発 | 天気・アクティビティ構成・画像生成上限（6 枚） |
| `P-05` | 長野県（`20`） | 1 泊 2 日 | 条件曖昧（テーマ未指定・予算未指定）、東京発 | HITL 発火・タイムアウト／スキップ耐性 |

### 2.2 常駐チャット（3 ケース）

| ID | 種別 | ユーザー発話例 | 検証ポイント |
|---|---|---|---|
| `C-01` | 質問応答（`answer`） | 「2日目のランチ候補の予算感と移動時間を教えて」 | 計画文脈の正確性・入力トークン効率 |
| `C-02` | 単日編集（`edit`） | 「2日目の午後を雨天でも楽しめる屋内スポットに変えて」 | 1 日編集の整合性・Evidence 解決・再検索削減 |
| `C-03` | 複数日編集（`edit`） | 「1日目と2日目の宿を温泉旅館寄りに見直して」 | 複数日（最大 3 日）編集のコスト・レイテンシ |

## 3. v0.5.x の役割別 LLM 呼び出し構造（移行前の主要コスト源）

| 役割 | 現行コード（v0.5.x） | 使用モデル / 思考 | 主なコスト要因 | v1.0.0（Pi 基盤）での対策 |
|---|---|---|---|---|
| `dayPlanner` | `apps/api/src/agents/flow/orchestrator.ts` | `gemini-3.8-flash` | 生ツール JSON の大量流入・日内重複検索 | 3 チャネル射影 + `EvidenceDoc` + `beforeTool` 重複排除（#119） |
| `subagent`（4 本） | `apps/api/src/agents/subagents/*.ts` | `gemini-3.5-flash-lite` | `research` / `enhancement` / `factcheck` / `summarize` の多段呼び出し | Subagent 4 本を全廃し単一ループ + 決定的検証へ統一（#94 / H2） |
| 画像プロンプト拡張 | `apps/api/src/agents/tools/generate-image.ts` | `gemini-3.8-flash` (`high` thinking + `google_search` + 3 step) | 画像 1 枚ごとに最大級のトークンを消費 | 決定的テンプレート化（トークン 0）+ `@google/genai` 直接呼び出し（#127） |
| `intent` | `apps/api/src/agents/chat/intent.ts` | `gemini-3.5-flash-lite` | 毎ターンの事前分類呼び出し | 廃止し単一会話 + `proposePlanEdit` ツールに統一（H2-2） |
| `answer` | `apps/api/src/agents/chat/answer.ts` | `gemini-3.8-flash` | 計画全文 JSON の毎ターン再投入 | 圧縮スナップショット + 共有 `EvidenceDoc`（H2-2） |
| `edit` | `apps/api/src/agents/chat/edit.ts` | `gemini-3.8-flash` | 二重ループ + 全日再検索 | `proposePlanEdit` + 共有 `EvidenceDoc`（H2-2） |

## 4. stg 実測手順

実環境での計測は **必ず stg 環境**（`https://dice-travel-agent-stg.yharuto.dev` / `https://dice-travel-agent-stg.api.yharuto.dev`）で実施する。

1. `dev` を `staging` へマージ・push し、stg D1 マイグレーション（`0005_llm_calls.sql`）と API/Web デプロイ完了を確認する。
   ```bash
   curl -sS https://dice-travel-agent-stg.api.yharuto.dev/health
   ```
2. stg UI（または `RATE_LIMIT_ALLOWLIST_CLIENT_IDS` 付与済みクライアント）で `P-01`〜`P-05` の計画生成および `C-01`〜`C-03` のチャットターンを実行する。
3. D1 `llm_calls` から役割別・モデル別の集計 SQL を実行する。
   ```bash
   pnpm --filter @repo/api exec wrangler d1 execute DB --env staging --remote --file ../../scripts/harness-baseline-summary.sql
   ```
4. Cloudflare AI Gateway（`dice-travel-agent-stg`）のログで `cf-aig-metadata`（`planId`, `sessionRole`, `env`, `harnessVersion`）を突合し、下表の `[TBD]` を埋める。

## 5. 実測ベースライン記録表（stg）

### 5.1 計画生成（1 計画あたり平均）

| 指標 | v0.5.x 実測値（stg） | v1.0.0 目標（#94 KPI） | 備考 |
|---|---:|---:|---|
| 総入力トークン | `[TBD]` | ベースライン比 -50% 以上 | `input_tokens` 合計 |
| 総出力トークン（うち reasoning） | `[TBD]` (`[TBD]`) | ベースライン比 -50% 以上 | `output_tokens` / `reasoning_tokens` |
| キャッシュヒット率 | `[TBD]` % | 計測・最大化 | `cache_read_tokens / input_tokens` |
| 推定コスト（USD / 計画） | `$[TBD]` | ベースライン比 -50% 以上 | `estimated_cost_usd` 合計 |
| エンドツーエンド所要時間 | `[TBD]` s | ベースライン同等以下 | `start()` → `done` |
| fallback / error 発火率 | `[TBD]` % | ベースライン同等以下 | `stop_reason` が `error` / `length` / `aborted` の割合 |

### 5.2 チャット（1 ターンあたり平均）

| 指標 | v0.5.x 実測値（stg） | v1.0.0 目標（#94 KPI） | 備考 |
|---|---:|---:|---|
| 入力トークン / ターン | `[TBD]` | ベースライン比 -60% 以上 | `session_role = 'chat'` |
| 出力トークン / ターン | `[TBD]` | 維持 | `output_tokens` 平均 |
| 推定コスト（USD / ターン） | `$[TBD]` | ベースライン比 -60% 以上 | `estimated_cost_usd` 平均 |
| レイテンシ（p50 / p95） | `[TBD]` ms / `[TBD]` ms | ベースライン同等以下 | `latency_ms` |

### 5.3 役割別トークン内訳

| 役割 | 呼び出し回数 | 入力トークン | 出力トークン | Reasoning | 推定コスト (USD) |
|---|---:|---:|---:|---:|---:|
| `dayPlanner` | `[TBD]` | `[TBD]` | `[TBD]` | `[TBD]` | `[TBD]` |
| `subagent` (`research`/`enhancement`/`factcheck`/`summarize`) | `[TBD]` | `[TBD]` | `[TBD]` | `[TBD]` | `[TBD]` |
| 画像プロンプト拡張 | `[TBD]` | `[TBD]` | `[TBD]` | `[TBD]` | `[TBD]` |
| `chat:intent` | `[TBD]` | `[TBD]` | `[TBD]` | `[TBD]` | `[TBD]` |
| `chat:answer` | `[TBD]` | `[TBD]` | `[TBD]` | `[TBD]` | `[TBD]` |
| `chat:edit` | `[TBD]` | `[TBD]` | `[TBD]` | `[TBD]` | `[TBD]` |

## 6. ロードマップ（#94）KPI 確定ルール

stg 実測値が埋まり次第、#94 の「目標（KPI・暫定）」を以下の実数ベースへ更新する:
- 1 計画生成あたりの総トークン上限（実測値 × 0.50 以下）
- チャット 1 ターンあたりの入力トークン上限（実測値 × 0.40 以下）
- 決定的品質メトリクス・LLM-as-Judge スコアの下限（実測値以上）
