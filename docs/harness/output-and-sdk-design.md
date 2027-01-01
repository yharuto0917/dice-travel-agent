# H1-5 結果出力方式・Grounding・画像プロンプト＆SDK整理 設計決定（#127）

本ドキュメントは、TabiDice Harness v1.0.0（#94 / #96）における結果出力方式・`googleSearch` Grounding の扱い・画像プロンプト軽量化および SDK 整理の確定仕様を定義する。H2-1（#117）・H2-2（#114）はこの入出力契約に従って実装する。

## 1. 計画・日程の構造化出力方式（確定）

- **採用方式**: `PiHarness` ツール強制（`finalizeDay` / `proposePlanEdit`）＋ `GenerationTask.onYield` 検証フック
- **実装**: `apps/api/src/agents/pi/output-contract.ts`
- **入出力契約**:
  - **計画生成（H2-1 / #117）**:
    - モデルは 8 ドメインツールで調査したのち、必ず `finalizeDay` ツールを呼び出して 1 日分の旅程を確定する。
    - `finalizeDay` は `PlanDayGenSchema` でバリデーションし、`EvidenceDoc` から `evidenceId` を実データ（座標・住所・URL・画像）へ復元する。未解決 ID・スキーマ違反があれば `isError: true` を返して自己修復を促し、正常時は `OutputContractDoc` へ原子コミットして `control: { terminate: true }` でランを終了する。
    - `planning` セッションで `finalizeDay` を呼ばずに平文終了しようとした場合は、`onYield` フックが `{ kind: "continue", continue: ... }` を返して呼び出しを強制する。
  - **チャット編集（H2-2 / #114）**:
    - 質問応答は通常テキストで返答し、旅程の編集提案時のみ `proposePlanEdit` ツール（対象 1〜3 日制限＋`PlanDayGenSchema` 検証＋Evidence 復元）を呼び出して `OutputContractDoc.pendingEdit` に確定保存する。

## 2. `googleSearch` Grounding の要否と接続方式（確定）

- **決定**: **`googleSearch` Grounding は廃止**し、8 ドメインツール（観光スポット・宿・飲食店・移動経路・天気・画像検索・Google Maps・計算）＋共有 `EvidenceDoc` に統一する。
- **理由**:
  - `pi-ai` の標準 Google プロバイダ契約に準拠し、不要な外部検索トークンとハルシネーションを削減できる。
  - 取得したすべての場所・URL・座標が `EvidenceDoc` の ID で追跡・検証可能になる。

## 3. 画像プロンプト拡張の軽量化と SDK 整理（確定）

- **プロンプト拡張**:
  - 旧実装の `generateText`（Supervisor モデル + `high` thinking + `google_search` + 3 ステップ）を廃止し、`buildDeterministicImagePrompt(subject)` による決定的テンプレート生成へ置き換え（画像 1 枚あたりのプロンプト生成トークンを **0** に削減）。
- **画像生成 SDK**:
  - `apps/api/src/agents/tools/generate-image.ts` を `pi-ai` と共通の `@google/genai` 直接呼び出し（AI Gateway パススルー `baseUrl` + `cf-aig-authorization`）へ移行。
- **`@ai-sdk/google` の撤去タイミング**:
  - H1 時点では旧 `TravelPlanningAgent` / `TravelChatAgent`（v0.5.x）が併存しているため、`@ai-sdk/google` パッケージ本体の削除は H2（#117 / #114 で旧生成・チャットフローを撤去するタイミング）に実施する。
