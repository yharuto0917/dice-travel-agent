# AGENTS.md

これはAI Agentがこのアプリケーションを実装するための統括的な構築戦略を記したファイルです。このファイルを逐次チェックし、この通りに進めなさい。

## 開発サイクル

以下の開発サイクルで開発を行います。指示に従って開発を進めなさい。

1. Issueから実装すべきタスクを確認します。
2. 実装計画に沿って実装を行います。実装上の注意点は以下を参考にすること。
3. 実装が終わり次第、PRを投げます。
4. ユーザー及びAI AgentによるReviewを実施します。Review内容を確認後、そのReviewが妥当だと判断したもののみ修正・改善を行って都度変更を加えます。
5. すべての修正が終了次第、ユーザーがマージしますので、コードベースを更新し最新の状態にしてから次のサイクルに移ります。

## branch strategy

- プロダクションは `main` ブランチとする（`main` push で本番環境へ自動デプロイ）。
- stg 環境へのデプロイ専用ブランチとして `staging` ブランチを設ける（`dev` から `staging` へマージ・push したタイミングで stg 環境へ自動デプロイ）。
- `dev` は開発統合ブランチとする。通常の機能開発・修正は `dev` ブランチから作業ブランチを切って行い、`dev` push では stg 自動デプロイは実行しない。
- 不要になったローカル、リモートブランチは適宜削除する。
- ブランチ名は"feat/readme", "docs/cloudflare-workers-get-started", "fix/worker-error-fix" のように、"操作種別/内容" の形式でわかりやすくする。
- 通常の機能開発 PR のベースブランチは `dev` とし、`main` には絶対にマージしないこと。`main` はいかなる際もユーザーの指示なしにマージ、編集しないこと。

## git commit messages

- コミットメッセージは日本語で記述すること。
- 変更点をわかりやすく簡潔に記載すること。
- 必要ならばIssueと紐づけること

## PR

- PRのタイトルは日本語で記述すること
- PRのボディは日本語で詳細の変更点、変更理由、対象Issue・コードを詳細に記述すること
- PRのベースブランチは原則 `dev` とし（stg デプロイ時は `dev` から `staging` へマージ）、`main` には絶対にマージしないこと。`main` はいかなる際もユーザーの指示なしにマージ、編集しないこと。
- PRは必ず `.github/pull_request_template.md` のチェックリストを埋めてから提出すること
- PRのチェックリストはユーザーがチェックリストを修正した場合、そのチェックリストに従うこと

## Issues

- Issuesのタイトルは日本語で記述すること
- Issuesのボディは日本語で詳細の変更点、変更理由、対象Issue・コードを詳細に記述すること（`.github/ISSUE_TEMPLATE/` の `task.yml` / `bug.yml` を活用する）
- Issueには適宜関連するタグ（enhancement, bug, documentation, task,など）を付けること
- Issueのステータスは適宜更新すること
- priorityを適切に設定すること
- priorityはHighest, High, Medium, Lowのいずれかを使用すること

## subagents

- subagentsを使用する際のモデルは必ずClaude Opus又はSonnet、Gemini Pro、Flashのどれかを使用し、それ以外のモデルは使用しないこと。
- リサーチタスクなどContextの肥大化が懸念されるタスクは積極的にsubagentsを用いること。

## 技術方針

- **APIフレームワーク**: APIは必ず Hono を使用すること。
- **データベースマイグレーション**: `drizzle-kit push` は禁止する。D1（`DB`）は `apps/api` で管理されており、マイグレーション履歴の一貫性維持と既存データ保護のため、必ず `pnpm --filter @repo/api db:generate` でマイグレーションファイルを生成し、`db:migrate:local` / `db:migrate:stg` / `db:migrate` で適用すること。
- **API濫用対策（二段防御）**: コストの高い生成系エンドポイントは、Cloudflare Turnstile（人間性検証, #49）→ Cookie単位レートリミット（回数制御, #17）の順で保護する。Turnstileの `site key`（公開）/ `secret key`（秘匿）は環境変数で管理し実値はコミット禁止。ローカルは未設定時にフロントが公式テストサイトキー・APIが検証バイパスで動作する（stg・本番はsecret必須）。詳細な設定手順は `README.md` を参照。

## 環境運用ルール（local / stg / prod）

- **実環境での動作確認は必ず stg 環境で行う**: 動作確認・疎通確認・E2E・Eval 検証などの実環境テストに本番環境（`https://dice-travel-agent.yharuto.dev` / `https://dice-travel-agent.api.yharuto.dev`）を使わず、必ず stg 環境（`https://dice-travel-agent-stg.yharuto.dev` / `https://dice-travel-agent-stg.api.yharuto.dev`）で実施すること。
- **デプロイフロー**:
  - `dev` は開発統合ブランチ（`dev` push では stg 自動デプロイを実行せず、CI のみ実行）
  - `staging` push（`dev` から `staging` へのマージ）→ GitHub Environment `staging` → stg D1 マイグレーション自動適用 → API stg（`dice-travel-agent-api-stg`）→ Web stg（`dice-travel-agent-web-stg`）→ ヘルスチェック
  - `main` push → GitHub Environment `production` → prod D1 マイグレーション → API prod（`dice-travel-agent-api`）→ Web prod（`dice-travel-agent-web`）
- **本番設定変更前の確認ルール**: `apps/api/wrangler.json`・`apps/web/wrangler.json` のトップレベル（本番）設定、GitHub Environment `production` の Secrets・Vars、本番 D1 / KV / R2 / AI Gateway / Turnstile / レートリミット上限、本番デプロイワークフローなど本番環境に影響する設定を変更する前は、必ずユーザーに事前確認を行い合意を得ること。stg 設定（`env.staging` 等）を編集する際も、トップレベルの本番設定に意図しない差分が入っていないことを `git diff` で確認すること。
- **シークレット管理**: API キー・トークン・署名鍵等の実値はコード・コミット・PR・ログに絶対に出力・コミットしないこと。

## 主要コマンド

- `pnpm dev`: ローカル開発環境の起動（Next.jsとHono Workerの同時起動）
- `pnpm check`: コード品質の一括チェック（lint, format:check, typecheck, test, build）
- `pnpm preview`: OpenNextビルド及びWranglerを用いたローカル動作確認
- `pnpm typegen`: Cloudflare Bindingsの型定義生成
- `pnpm --filter @repo/api db:generate`: Drizzleスキーマ変更からマイグレーションファイルを生成
- `pnpm --filter @repo/api db:migrate:local`: ローカルD1へマイグレーションを適用
- `pnpm db:migrate:stg`: stg D1（`dice-travel-agent-db-stg`）へマイグレーションを適用
- `pnpm --filter @repo/api db:migrate`: 本番D1（`dice-travel-agent-db`）へマイグレーションを適用
- `pnpm deploy:stg`: stg環境へのデプロイ（`api` Worker（`@repo/api`）を先にデプロイしてから `web` Worker（`@repo/web`）をデプロイする。通常は `staging` push によるCDで実行）
- `pnpm deploy`: 本番環境へのデプロイ（`api` Worker（`@repo/api`）を先にデプロイしてから `web` Worker（`@repo/web`）をデプロイする。通常は `main` push によるCDで実行）
