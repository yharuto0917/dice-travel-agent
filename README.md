# TabiDice

[![CI](https://github.com/yharuto0917/dice-travel-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/yharuto0917/dice-travel-agent/actions/workflows/ci.yml)
![Next.js](https://img.shields.io/badge/Next.js-000000?style=flat-square&logo=nextdotjs&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?style=flat-square&logo=cloudflareworkers&logoColor=white)
![Durable Objects](https://img.shields.io/badge/Durable_Objects-F38020?style=flat-square&logo=cloudflare&logoColor=white)
![Gemini API](https://img.shields.io/badge/Gemini_API-8E75C2?style=flat-square&logo=googlegemini&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Biome](https://img.shields.io/badge/Biome-60A5FA?style=flat-square&logo=biome&logoColor=white)
![Vitest](https://img.shields.io/badge/Vitest-6E9F18?style=flat-square&logo=vitest&logoColor=white)
![Turborepo](https://img.shields.io/badge/Turborepo-EF4444?style=flat-square&logo=turborepo&logoColor=white)
![Tailwind CSS v4](https://img.shields.io/badge/Tailwind_CSS_v4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white)

TabiDice は、Cloudflare のエッジコンピューティング環境（Cloudflare Workers & Durable Objects）と Gemini (Vercel AI SDK) を活用した、AI 駆動型の双方向マルチエージェント旅行計画プランナーです。

---

## 🌟 主な機能

### 1. 自律型マルチエージェント旅行計画
ユーザーが提示した旅行の条件（日程、人数、目的地、予算など）に基づき、Supervisor エージェントがスケジュール（Durable Objects）を駆動します。日々の予定作成をループで実行し、各タスクを Capability Pool のサブエージェントやツールに委譲します。

* **Research Agent**: 観光地、ホテル、飲食店、ルートなどの情報を収集。
* **Enhancement Agent**: 提案された計画をブラッシュアップし魅力的に拡張。
* **Factcheck Agent**: 収集した情報の信憑性やルートの実現可能性を検証。
* **Summarize Agent**: 複雑なスケジュールを分かりやすく要約。

### 2. Human-in-the-Loop (HITL) 連携
エージェントが計画中に「どちらのホテルが好みか」「予算を少し超過しても良いか」といった選択肢や不明点に直面した際、エージェントは自動的に処理を一時停止し、ユーザーに質問を投げます。ユーザーからの回答をトリガーにして計画の構築が自動で再開されます。

### 3. インタラクティブな旅行チャット & 編集ループ
計画生成後、ユーザーはチャットインターフェースを通じて旅行エージェントに直接修正の指示を出すことができます。チャット入力の意図（計画の編集 / 質問 / 無関係な内容）を AI が自動判定し、編集ループや QA ループを再駆動して計画 JSON を動的に更新・再検証します。

### 4. 豊富な 3D グラフィックとリッチな UI
ダイス（サイコロ）を振るインタラクティブな演出や、地図データと連携した地理的ビジュアライゼーションを **React Three Fiber (Three.js)** を用いて実装。エッジAIのスピーディな応答と相まって、極めてプレミアムなユーザー体験を提供します。

### 5. しおりのPDF保存
完成した旅のしおりを、ブラウザの印刷ダイアログ（`window.print()`）からレイアウト崩れなくPDFとして保存・印刷できます。
* **フォント・レイアウト最適化**: 画面表示と同じフォント指定のまま、文字を選択・検索できるベクターPDFとして書き出し。欧文は `M PLUS Rounded 1c`、日本語グリフは Web フォントを配信せず端末の丸ゴシックへフォールバックします（CJK サブセットは容量が大きいため意図的に読み込んでいません）。
* **アセット・フォントの自動同期**: 印刷前に画面外の遅延ロード画像 (`loading="lazy"`) を同期ロード化し、デコードと Web フォントの読み込み完了 (`document.fonts.ready`) を待ち合わせてからダイアログを起動。`Cmd+P` などボタンを経由しない印刷でも `beforeprint` で画像の即時ロード化とファイル名の差し替えを行います。
* **レイアウト・改ページ制御**: A4用紙サイズに最適化し、ヘッダー・チャットなどの不要UIを自動隠蔽。表紙の後の自動改ページや、予定カードの途中切断防止（`break-inside: avoid`）を適用。
* **保存ファイル名の自動設定**: 計画タイトルに応じたファイル名（例: `旅のしおり_京都2泊3日の旅.pdf`）を既定ファイル名として出力。
* **準備結果の通知**: 画像の読み込み失敗やフォント準備のタイムアウトが起きた場合は、印刷は続行したうえでボタン下に注意書きを表示します。

---

## 🛠️ 技術スタック

### フロントエンド
* **フレームワーク**: Next.js 16.x (App Router, OpenNext により Cloudflare Workers にデプロイ)
* **言語**: TypeScript, React 19
* **スタイリング**: Tailwind CSS v4, Vanilla CSS
* **状態管理**: Zustand, TanStack Query
* **グラフィックス**: React Three Fiber, React Three Drei, Cannon (3D 物理演算), D3-geo
* **UI コンポーネント / アイコン**: Phosphor Icons

### バックエンド (API)
* **フレームワーク**: Hono (Edge-optimized API framework)
* **エージェント基盤**: Cloudflare Agents SDK (Durable Objects による状態・WebSocket 接続の管理)
* **LLM 統合**: Vercel AI SDK (`ai` / `@ai-sdk/google`)
* **モデル**: Gemini 3.8 Flash (Supervisor) / Gemini 3.5 Flash Lite (Subagents) (Cloudflare AI Gateway 経由によるロギングと監視)
* **データベース**: Cloudflare D1 (SQLite 互換) & Drizzle ORM
* **ストレージ / キャッシュ**: Cloudflare KV (レート制限・サイトキャッシュなど), Cloudflare R2 (アセットバケット)

### 外部 API 連携 (ツール)
* **Google Maps API**: ジオコーディング、目的地間の距離・移動時間算出
* **楽天トラベル API**: 国内ホテル情報の検索
* **ホットペッパー API**: グルメ情報の検索
* **Foursquare API**: 周辺の観光スポットや施設の検索
* **Unsplash API**: スポット紹介用の高品質な画像の取得
* **気象 API**: 現地の天気予報データの取得

---

## 🛡️ セキュリティ & API 悪用対策
コストの高い生成AIや外部検索 API の無駄な呼び出しを防ぐため、二重の保護措置を施しています。
1. **Cloudflare Turnstile**: 人間性検証をフロントエンドで行いボットによる大量アクセスを防ぎます。
2. **レートリミット (Cookie/IP単位)**: 一定時間内のプラン生成・チャット送信回数をデータベース/メモリ上でカウントし制御します。

### staging 環境のドメイン・Turnstile・CORS・レートリミット設定
staging 環境でも本番と同等の二段防御（Turnstile → レートリミット）と認証 Cookie 挙動を検証できるよう、以下の構成を採用しています。

#### ドメイン構成（`yharuto.dev` 配下のカスタムドメイン）
| 用途 | staging ドメイン | Worker 名 |
| --- | --- | --- |
| Web (Next.js / OpenNext) | `https://dice-travel-agent-stg.yharuto.dev` | `dice-travel-agent-web-stg` |
| API (Hono / Durable Objects) | `https://dice-travel-agent-stg.api.yharuto.dev` | `dice-travel-agent-api-stg` |

* **カスタムドメインを採用した理由**: 匿名クライアント識別用の署名付き `cid` Cookie および chat access token Cookie に `SameSite=Lax; Secure; HttpOnly` を設定しています。`*.workers.dev` は Public Suffix List に登録されているためサブドメイン同士でも cross-site 扱いとなり、資格情報付き `fetch` (`credentials: "include"`) や WebSocket で Cookie が送信されません。本番と同じ `yharuto.dev` 配下のカスタムドメインに揃えることで、same-site の Cookie 挙動を再現しています。

#### Turnstile（stg 専用ウィジェット）
* Cloudflare Turnstile はホスト名単位で許可ドメインを判定するため、本番ウィジェット (`dice-travel-agent`) とは別に stg 専用ウィジェット (`dice-travel-agent-stg` / 許可ドメイン: `dice-travel-agent-stg.yharuto.dev` / モード: `managed`) を運用しています。
* GitHub Environment `staging` の `NEXT_PUBLIC_TURNSTILE_SITE_KEY`（Var）と `TURNSTILE_SECRET_KEY`（Secret）で管理し、stg でもローカル以外のホスト名として本番同様に `siteverify` を実行します（`localhost` / `127.0.0.1` のみ公式テストサイトキー＆検証バイパス）。

#### CORS 許可オリジン・レートリミット環境変数
本番の既定動作（`WEB_ORIGIN` 単一許可、計画生成 `2回/日`・チャット `20回/日`）は変更せず、以下の任意環境変数で環境別に調整できます。

| 環境変数 | 種別 | 既定値（未設定/不正値時） | stg 設定値 | 用途・仕様 |
| --- | --- | --- | --- | --- |
| `CORS_ALLOWED_ORIGINS` | 任意 | なし | 未設定（`WEB_ORIGIN` のみ） | カンマ区切りの追加 CORS 許可オリジン。設定値側は前後空白・末尾スラッシュを正規化した有効な `http(s)` オリジンのみ採用し、リクエストの `Origin` とは厳密一致で比較（`*` やパス付き URL は無視）。 |
| `RATE_LIMIT_PLAN_DAILY` | 任意 | `2` | `"50"` | 計画生成の 1 日上限（正の整数文字列）。未設定・空文字・0 以下・非整数時は本番既定の `2` へ安全にフォールバック。 |
| `RATE_LIMIT_CHAT_DAILY` | 任意 | `20` | `"200"` | 常駐チャットの 1 日上限（正の整数文字列）。未設定・空文字・0 以下・非整数時は本番既定の `20` へ安全にフォールバック。 |
| `RATE_LIMIT_ALLOWLIST_CLIENT_IDS` | 任意 | なし | 未設定（必要時に指定） | カンマ区切りの免除 `clientId` 一覧。一致するクライアントは D1 カウンタを消費せず `allowed: true`（`used: 0` / `remaining: limit`）を返し、通常のレートリミットレスポンス形を維持する。 |

### 常駐チャットの接続認可 (chat access token)
常駐チャットは Durable Object の WebSocket (`/agents/travel-chat-agent/{planId}`) で動くため、Cookie ミドルウェアを経由しません。そこで **planId 限定・短期 (2時間) の署名付きトークン** を発行し、接続時に Worker 側で検証します。

* **計画生成から進む場合**: `POST /plans` が Turnstile 検証を通ったリクエストの中でトークンも返すため、しおり到達時に再チャレンジを求めません。
* **Home の作成履歴・URL 直開きの場合**: 所有者確認 → Turnstile 検証を通してから `POST /plans/:id/chat-access` でトークンを発行します。
* トークンは `planId` / `clientId` / 有効期限を署名対象に含むため、他の計画へ流用したり、別のクライアントが使い回すことはできません。

認可ゲートの経路判定は、実際に Durable Object へ振り分ける partyserver とまったく同じ規則 (`pathname.split("/").filter(Boolean)`) で行います。接頭辞の前方一致で判定すると `/agents//travel-chat-agent/{planId}` のように空セグメントを挟んだ URL がゲートだけを迂回し、`AIChatAgent` の `/get-messages`（会話全文を返す HTTP エンドポイント）へ到達できてしまうためです。

トークンの署名鍵は `CHAT_ACCESS_SECRET` です。ローカル開発では `apps/api/.dev.vars` に設定してください。本番は GitHub Secrets に `CHAT_ACCESS_SECRET` を登録すると、デプロイワークフロー（`.github/workflows/deploy.yml`）が他のランタイム Secrets と一緒に Worker へ同期します。**GitHub Secrets 側が未登録のままだと `POST /plans`（計画生成）と `POST /plans/:id/chat-access` が 500 で失敗する**ため、デプロイは同期前に未設定を検知して失敗するようにしています。Turnstile 側はローカルでは公式テストサイトキー／`TURNSTILE_SECRET_KEY` 未設定時の検証バイパスがそのまま働きます。

### 環境別 Secrets / Vars 管理（staging / production）
CI/CD デプロイ時の秘匿情報（Secrets）および公開設定（Vars）は、GitHub Environments の `staging` と `production` に分離して管理します。

* **デプロイブランチ保護（Custom branch policies）**:
  * `staging`: `staging` ブランチのみデプロイ許可（通常の開発統合は `dev` ブランチで行い、stg へデプロイしたいタイミングで `staging` ブランチへマージします。`dev` ブランチは stg デプロイ対象外です）
  * `production`: `main` ブランチのみデプロイ許可
* **解決優先順位**: GitHub Actions では Environment レベルの値が Repository レベルより優先されます。アカウント共通の `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` 等は Repository Secrets から継承されます。
* **本番マージ前の必須作業**: 現行本番デプロイ互換のため既存の Repository Secrets（7個）は保持していますが、外部 API キー（7個）は `.dev.vars` から自動投入していません。**`main` マージ前に本番用の外部 API キーを `production` Environment へ手動登録してください**（未設定の必須 Secret があると `.github/workflows/deploy.yml` の `Sync runtime secrets` で fail-fast します）。

#### Secrets 一覧

| キー名 | 要否 | 管理スコープ | 用途 | staging / production の違い |
| --- | --- | --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | 必須 | Repository | Workers デプロイ・Secrets 同期・D1 マイグレーション認証 | 同一 Cloudflare アカウントのため共通継承 |
| `CLOUDFLARE_ACCOUNT_ID` | 必須 | Repository | デプロイ先 Cloudflare アカウント ID | 同一 Cloudflare アカウントのため共通継承 |
| `GEMINI_API_KEY` | 必須（CI fail-fast） | Environment | Google AI Studio API キー（LLM・画像生成） | 環境別に登録（本番は Repository 継承可） |
| `AI_GATEWAY_TOKEN` | 必須（CI fail-fast） | Environment | Cloudflare AI Gateway 認証トークン | 環境別に登録（本番は Repository 継承可） |
| `TURNSTILE_SECRET_KEY` | 必須（CI fail-fast） | Environment | Cloudflare Turnstile サーバー側検証シークレット | **環境別 Widget に対応した別キーを必須分離** |
| `COOKIE_SECRET` | 必須（CI fail-fast） | Environment | 匿名クライアント識別 Cookie (`cid`) の署名鍵 | **環境ごとに独立したランダム値で必須分離** |
| `CHAT_ACCESS_SECRET` | 必須（CI fail-fast） | Environment | 常駐チャット WebSocket トークンの署名鍵 | **環境ごとに独立したランダム値で必須分離** |
| `GOOGLE_MAPS_API_KEY` | 必須（CI fail-fast） | Environment | Google Maps API（ジオコーディング / POI / 経路検索） | 環境別に登録（`production` は手動登録） |
| `HOTTOPEPPER_KEY` | 必須（CI fail-fast） | Environment | ホットペッパーグルメ API（飲食店検索、※スペル注意） | 環境別に登録（`production` は手動登録） |
| `RAKUTEN_APP_ID` | 必須（CI fail-fast） | Environment | 楽天トラベル API アプリケーション ID（宿泊検索） | 環境別に登録（`production` は手動登録） |
| `RAKUTEN_ACCESS_KEY` | 必須（CI fail-fast） | Environment | 楽天 API アクセスキー（本番 Worker 登録済み） | 環境別に登録（`production` は手動登録） |
| `FOURSQUARE_KEY` | 必須（CI fail-fast） | Environment | Foursquare Places API キー（周辺スポット検索） | 環境別に登録（`production` は手動登録） |
| `UNSPLASH_ACCESS_KEY` | 必須（CI fail-fast） | Environment | Unsplash API アクセスキー（画像検索） | 環境別に登録（`production` は手動登録） |
| `UNSPLASH_SECRET_KEY` | 必須（CI fail-fast） | Environment | Unsplash API シークレットキー（本番 Worker 登録済み） | 環境別に登録（`production` は手動登録） |
| `PEXELS_API_KEY` | 任意（非空時のみ同期） | Environment | Pexels API キー（Unsplash 失敗時の画像検索フォールバック） | 未設定でもデプロイ可（設定時のみ同期） |

#### Vars（公開環境変数）一覧

Web Worker（`apps/web`）の OpenNext ビルド時に注入される公開値です。

| 変数名 | 要否 | staging | production |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_API_BASE_URL` | 必須 | `https://dice-travel-agent-stg.api.yharuto.dev` | `https://dice-travel-agent.api.yharuto.dev` |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | 必須 | stg 用 Turnstile Widget の Site Key | prod 用 Turnstile Widget の Site Key |

#### GitHub Environments 設定・登録手順

GitHub リポジトリの `Settings > Environments` または `gh` CLI から `staging` / `production` Environment とブランチ保護を設定します。シークレットの実値は絶対にリポジトリやログへ残さず、`gh` CLI の対話入力または標準入力パイプ経由で登録してください。

```bash
# 1. GitHub Environments とデプロイブランチ保護の作成（初回のみ）
gh api -X PUT repos/yharuto0917/dice-travel-agent/environments/production \
  --input - <<< '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
gh api -X POST repos/yharuto0917/dice-travel-agent/environments/production/deployment-branch-policies \
  -f name=main -f type=branch

gh api -X PUT repos/yharuto0917/dice-travel-agent/environments/staging \
  --input - <<< '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
gh api -X POST repos/yharuto0917/dice-travel-agent/environments/staging/deployment-branch-policies \
  -f name=staging -f type=branch

# 2. 署名鍵は環境ごとに独立したランダム値を生成して登録（staging / production で使い回さない）
openssl rand -hex 32 | tr -d '\n' | gh secret set COOKIE_SECRET --env staging
openssl rand -hex 32 | tr -d '\n' | gh secret set CHAT_ACCESS_SECRET --env staging

# 3. 外部 API キーを Environment へ登録（コマンド引数に実値を渡さず対話入力で設定）
#    ※ production は main マージ前に本番用の値を手動登録すること（.dev.vars を流用しない）
gh secret set GOOGLE_MAPS_API_KEY --env production
gh secret set HOTTOPEPPER_KEY --env production
gh secret set RAKUTEN_APP_ID --env production
gh secret set RAKUTEN_ACCESS_KEY --env production
gh secret set FOURSQUARE_KEY --env production
gh secret set UNSPLASH_ACCESS_KEY --env production
gh secret set UNSPLASH_SECRET_KEY --env production

# 4. 公開環境変数（Vars）の登録
gh variable set NEXT_PUBLIC_API_BASE_URL --env staging --body "https://dice-travel-agent-stg.api.yharuto.dev"
gh variable set NEXT_PUBLIC_TURNSTILE_SITE_KEY --env staging --body "<stg-turnstile-site-key>"
gh variable set NEXT_PUBLIC_API_BASE_URL --env production --body "https://dice-travel-agent.api.yharuto.dev"
gh variable set NEXT_PUBLIC_TURNSTILE_SITE_KEY --env production --body "<prod-turnstile-site-key>"

# 5. 登録状況・ブランチ保護の確認（Secrets はキー名と更新日時のみ表示）
gh secret list --env staging
gh secret list --env production
gh variable list --env staging
gh variable list --env production
gh api repos/yharuto0917/dice-travel-agent/environments/production/deployment-branch-policies
gh api repos/yharuto0917/dice-travel-agent/environments/staging/deployment-branch-policies
```

### Durable Object のマイグレーション
常駐チャット用に `TravelChatAgent` (SQLite-backed Durable Object) を追加しています（`apps/api/wrangler.json` の migration tag `v2`）。D1 側のスキーマ変更はマイグレーションファイルで管理し、`drizzle-kit push` は使用しません。

```bash
pnpm --filter @repo/api db:generate      # スキーマ変更からマイグレーションを生成
pnpm --filter @repo/api db:migrate:local # ローカル D1 へ適用
pnpm --filter @repo/api db:migrate       # 本番 D1 へ適用
```

`0004_nice_scorpion.sql` は、旧実装の並行確定で生じうる重複 `(plan_id, version)` を
保存日時が最も早い1行へ整理してから `UNIQUE INDEX` を追加します。既存データに重複が
残っていても migration を適用でき、適用後は同じ版の二重保存がデータベース側でも拒否されます。

---

## 🌐 環境構成（local / stg / prod）

TabiDice は **local**・**stg（検証環境）**・**prod（本番環境）** の 3 環境で構成されています。通常の機能開発は `dev` ブランチへ統合し（`dev` push では stg 自動デプロイを実行しません）、stg へ反映するタイミングで `dev` を `staging` ブランチへマージして自動デプロイします。実環境での動作確認・疎通テスト・Eval 検証は本番環境を使わず、必ず **stg 環境**で行います。

```mermaid
flowchart LR
  subgraph Local["local (ローカル開発)"]
    L_DEV["pnpm dev"] --> L_WEB["Next.js (localhost:3000)"]
    L_WEB --> L_API["Hono / Wrangler (localhost:8787)"]
    L_API --> L_RES["ローカル D1 / KV / R2 / DO"]
  end

  subgraph Staging["stg (検証環境)"]
    S_TRG["staging push (dev からマージ)"] --> S_ENV["GitHub Env: staging"]
    S_ENV --> S_PIPE["D1 Migration → API → Web → Health Check"]
    S_PIPE --> S_WEB["Web: dice-travel-agent-web-stg"]
    S_WEB -->|"Service Binding / HTTPS"| S_API["API: dice-travel-agent-api-stg"]
    S_API --> S_D1["D1: dice-travel-agent-db-stg"]
    S_API --> S_KV["KV: dice-travel-agent-kv-stg"]
    S_API --> S_R2["R2: dice-travel-agent-assets-stg"]
    S_API --> S_AIG["AI Gateway: dice-travel-agent-stg"]
    S_API --> S_DO["DO: TravelPlanningAgent / TravelChatAgent"]
  end

  subgraph Production["prod (本番環境)"]
    P_TRG["main push"] --> P_ENV["GitHub Env: production"]
    P_ENV --> P_PIPE["D1 Migration → API → Web"]
    P_PIPE --> P_WEB["Web: dice-travel-agent-web"]
    P_WEB -->|"Service Binding / HTTPS"| P_API["API: dice-travel-agent-api"]
    P_API --> P_D1["D1: dice-travel-agent-db"]
    P_API --> P_KV["KV: dice-travel-agent-kv"]
    P_API --> P_R2["R2: dice-travel-agent-assets"]
    P_API --> P_AIG["AI Gateway: dice-travel-agent"]
    P_API --> P_DO["DO: TravelPlanningAgent / TravelChatAgent"]
  end
```

| 項目 | local | stg（検証環境） | prod（本番環境） |
| --- | --- | --- | --- |
| **トリガー / ブランチ** | ローカル実行 (`pnpm dev`) | `staging` push（自動デプロイ、`dev` からマージ。`dev` は開発統合用で自動デプロイ対象外） | `main` push（自動デプロイ） |
| **GitHub Environment** | — | `staging` | `production` |
| **デプロイフロー** | ローカル同時起動 | stg D1 マイグレーション自動適用 → API stg → Web stg → ヘルスチェック | prod D1 マイグレーション → API prod → Web prod |
| **Web URL** | `http://localhost:3000` | `https://dice-travel-agent-stg.yharuto.dev` | `https://dice-travel-agent.yharuto.dev` |
| **Web Worker** | Next.js dev | `dice-travel-agent-web-stg` | `dice-travel-agent-web` |
| **API URL** | `http://localhost:8787` | `https://dice-travel-agent-stg.api.yharuto.dev` | `https://dice-travel-agent.api.yharuto.dev` |
| **API Worker** | Wrangler dev | `dice-travel-agent-api-stg` | `dice-travel-agent-api` |
| **D1 データベース** | ローカルエミュレーション | `dice-travel-agent-db-stg` | `dice-travel-agent-db` |
| **KV Namespace** | ローカルエミュレーション | `dice-travel-agent-kv-stg` | `dice-travel-agent-kv` |
| **R2 バケット** | ローカルエミュレーション | `dice-travel-agent-assets-stg` | `dice-travel-agent-assets` |
| **AI Gateway** | 任意（ローカル設定） | `dice-travel-agent-stg` | `dice-travel-agent` |
| **Durable Objects** | `TravelPlanningAgent`, `TravelChatAgent`（ローカル） | `TravelPlanningAgent`, `TravelChatAgent` | `TravelPlanningAgent`, `TravelChatAgent` |

---

## 📂 プロジェクト構成

```text
.
├── apps/
│   ├── api/          # APIサーバー (Cloudflare Workers & Hono & Durable Objects)
│   └── web/          # フロントエンド (Next.js 16)
├── packages/
│   ├── shared/       # フロントエンドとAPIで共有する共通ロジック、Zodスキーマ、型定義
│   └── tsconfig/     # プロジェクト全体で共有する TypeScript の設定
├── package.json      # ワークスペース全体の依存関係やスクリプト定義
└── pnpm-workspace.yaml # pnpm workspace の定義ファイル
```

---

## 🚀 主要コマンド

* `pnpm dev`: ローカル開発環境の同時起動 (Next.js / Hono Workers)
* `pnpm build`: プロジェクト全体のビルド
* `pnpm check`: コード品質の一括チェック (lint, format:check, typecheck, test, build)
* `pnpm format`: Biome によるコードの自動整形
* `pnpm lint`: Biome による静的コード解析
* `pnpm test`: Vitest による単体・統合テストの実行
* `pnpm typegen`: Cloudflare Bindings の型定義生成
* `pnpm db:migrate:stg`: stg D1（`dice-travel-agent-db-stg`）へのマイグレーション適用
* `pnpm deploy:stg`: stg 環境へのデプロイ（API Worker → Web Worker の順でデプロイ）
* `pnpm deploy`: 本番環境へのデプロイ


