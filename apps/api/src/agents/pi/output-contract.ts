import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineDoc,
  defineExtension,
  defineTool,
  type Extension,
  GenerationTask,
  hook,
  type JsonObject,
  type ToolExecutionApi,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { arr, int, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { type PlanDay, PlanDayGenSchema, type PlanItem } from "@repo/shared";
import { EvidenceDoc, resolvePlanItemsFromEvidence } from "./evidence-store";
import type { PiSessionRole } from "./models";

/** 1 回のチャット編集で変更を許可する最大日数。 */
export const MAX_EDIT_TARGET_DAYS = 3;

/** チャット編集提案の構造（`proposePlanEdit` の確定結果）。 */
export interface ProposedPlanEdit extends JsonObject {
  readonly summary: string;
  readonly targetDays: number[];
  readonly updatedDays: JsonValue;
  readonly unresolvedEvidenceIds: string[];
  readonly recordedAt: number;
}

/** 会話単位で保持する構造化出力結果ドキュメント。 */
export interface OutputContractState extends JsonObject {
  finalizedDay: JsonValue | null;
  pendingEdit: ProposedPlanEdit | null;
}

/**
 * `finalizeDay` / `proposePlanEdit` の確定結果を保持する会話スコープドキュメント（#127）。
 * `onYield` 検証フックが `finalizeDay` の実行有無を判定するためにも参照する。
 */
export const OutputContractDoc = defineDoc<OutputContractState>({
  kind: "tabidice.output-contract",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    finalizedDay: null,
    pendingEdit: null,
  }),
  checkpointWhen: (_value, ops) => ops.length >= 4,
});

const planItemParamSchema = obj({
  id: str({ description: "Unique item ID within the day (e.g. d1-1)" }),
  type: oneOf(["spot", "meal", "lodging", "transport", "activity", "free"], {
    description: "Itinerary item category",
  }),
  title: str({ description: "Short Japanese title of the activity/place" }),
  description: str({
    description: "1-2 sentences in Japanese explaining highlights and what to enjoy",
  }),
  startTime: opt(str({ description: 'Start time in "HH:mm" format' })),
  durationMin: opt(int({ minimum: 0, description: "Duration in minutes" })),
  costAmountJpy: opt(num({ minimum: 0, description: "Estimated cost in JPY" })),
  locationName: opt(str({ description: "Place name" })),
  evidenceId: opt(
    str({ description: "Evidence ID from domain tools (e.g. poi:3f2a, rest:8b1c, hotel:1d4e)" }),
  ),
  imagePriority: opt(int({ minimum: 1, maximum: 3, description: "1=must show photo, 3=optional" })),
});

const planDayParamSchema = obj({
  dayNumber: int({ minimum: 1, description: "1-indexed day number" }),
  date: opt(str({ description: 'ISO date "YYYY-MM-DD" if known' })),
  title: opt(str({ description: "Short Japanese day title" })),
  items: arr(planItemParamSchema, { description: "Ordered itinerary items for the day" }),
});

const outputAckSchema = obj({
  accepted: oneOf([true, false]),
  dayNumber: opt(int()),
  targetDays: opt(arr(int())),
  itemCount: opt(int()),
  resolvedEvidenceCount: opt(int()),
});

type RawDayInput = {
  dayNumber: number;
  date?: string;
  title?: string;
  items: Array<{
    id: string;
    type: "spot" | "meal" | "lodging" | "transport" | "activity" | "free";
    title: string;
    description: string;
    startTime?: string;
    durationMin?: number;
    costAmountJpy?: number;
    locationName?: string;
    evidenceId?: string;
    imagePriority?: number;
  }>;
};

/** ツール引数から共有 `PlanDayGenSchema` 準拠の候補へ正規化する。 */
function normalizeRawDayInput(raw: RawDayInput): unknown {
  return {
    dayNumber: raw.dayNumber,
    ...(raw.date ? { date: raw.date } : {}),
    ...(raw.title ? { title: raw.title } : {}),
    items: raw.items.map((item) => ({
      id: item.id,
      type: item.type,
      title: item.title,
      description: item.description,
      ...(item.startTime ? { startTime: item.startTime } : {}),
      ...(item.durationMin !== undefined ? { durationMin: item.durationMin } : {}),
      ...(item.costAmountJpy !== undefined
        ? { cost: { amount: Math.round(item.costAmountJpy), currency: "JPY", approx: true } }
        : {}),
      ...(item.locationName ? { location: { name: item.locationName } } : {}),
      ...(item.evidenceId ? { evidenceId: item.evidenceId } : {}),
      ...(item.imagePriority !== undefined ? { imagePriority: item.imagePriority } : {}),
    })),
  };
}

/**
 * 1 日分の旅程入力を `PlanDayGenSchema` で検証し、共有 Evidence Store から実データを復元する。
 * スキーマ不備または未解決 Evidence ID がある場合はエラー理由配列を返す。
 */
export function validateAndHydrateDay(
  raw: RawDayInput,
  evidenceState: Awaited<ReturnType<ToolExecutionApi["snapshot"]>> extends infer _
    ? Parameters<typeof resolvePlanItemsFromEvidence>[1]
    : never,
): { ok: true; day: PlanDay; resolvedCount: number } | { ok: false; errors: string[] } {
  const parsed = PlanDayGenSchema.safeParse(normalizeRawDayInput(raw));
  if (!parsed.success) {
    const errors = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "root"}: ${issue.message}`,
    );
    return { ok: false, errors };
  }

  const hydrated = resolvePlanItemsFromEvidence(
    parsed.data.items as unknown as PlanItem[],
    evidenceState,
  );

  if (hydrated.unresolvedIds.length > 0) {
    return {
      ok: false,
      errors: [
        `存在しない evidenceId が含まれています: ${hydrated.unresolvedIds.join(", ")}。取得済みツールの evidenceId のみ指定するか、evidenceId を省略してください。`,
      ],
    };
  }

  return {
    ok: true,
    day: {
      dayNumber: parsed.data.dayNumber,
      ...(parsed.data.date ? { date: parsed.data.date } : {}),
      ...(parsed.data.title ? { title: parsed.data.title } : {}),
      items: hydrated.items,
    },
    resolvedCount: hydrated.resolvedIds.length,
  };
}

/**
 * H2-1 (#117) / H2-2 (#114) の入出力契約となる構造化出力ツール群（#127）。
 *
 * - `finalizeDay`: 1 日分の旅程を検証・Evidence 解決して確定し、`control.terminate = true` で終了する
 * - `proposePlanEdit`: チャットからの 1〜3 日分の修正案を検証・Evidence 解決して提案保存する
 */
export function buildOutputContractTools(): ToolRegistration[] {
  const finalizeDay = defineTool({
    name: "finalizeDay",
    description:
      "Finalize and commit one day's itinerary. Must be called once you have gathered enough evidence to complete the day's schedule.",
    replay: "safe",
    parameters: planDayParamSchema,
    structuredOutputSchema: outputAckSchema,
    async execute(args, api, ctx) {
      const evidence = await api.snapshot(EvidenceDoc, ctx);
      const checked = validateAndHydrateDay(args as unknown as RawDayInput, evidence);
      if (!checked.ok) {
        return {
          output: [
            {
              type: "text",
              text: `finalizeDay 検証エラー:\n- ${checked.errors.join("\n- ")}`,
            },
          ],
          structuredOutput: { accepted: false },
          isError: true,
          details: { accepted: false, errors: checked.errors },
        };
      }

      await api.commit(async (tx) => {
        const doc = await tx.doc(OutputContractDoc, api.conversationId);
        doc.finalizedDay = checked.day as unknown as JsonValue;
      }, ctx);

      const ack = {
        accepted: true,
        dayNumber: checked.day.dayNumber,
        itemCount: checked.day.items.length,
        resolvedEvidenceCount: checked.resolvedCount,
      };
      return {
        output: [{ type: "text", text: JSON.stringify(ack) }],
        structuredOutput: ack,
        details: ack,
        control: { terminate: true },
      };
    },
  });

  const proposePlanEdit = defineTool({
    name: "proposePlanEdit",
    description:
      "Propose a structured itinerary edit for 1 to 3 target days in chat mode. Validates schema and resolves evidence IDs before presenting the edit proposal to the user.",
    replay: "safe",
    parameters: obj({
      summary: str({ description: "Short Japanese summary of what changed in this proposal" }),
      targetDays: arr(int({ minimum: 1 }), {
        description: "Day numbers being edited (1 to 3 days)",
      }),
      updatedDays: arr(planDayParamSchema, {
        description: "Full updated PlanDay objects corresponding to targetDays",
      }),
    }),
    structuredOutputSchema: outputAckSchema,
    async execute(args, api, ctx) {
      const uniqueTargets = [...new Set(args.targetDays)];
      if (uniqueTargets.length === 0 || uniqueTargets.length > MAX_EDIT_TARGET_DAYS) {
        const msg = `編集対象の日数は 1〜${MAX_EDIT_TARGET_DAYS} 日以内で指定してください（指定: ${uniqueTargets.length} 日）。`;
        return {
          output: [{ type: "text", text: msg }],
          structuredOutput: { accepted: false },
          isError: true,
          details: { accepted: false, errors: [msg] },
        };
      }

      const evidence = await api.snapshot(EvidenceDoc, ctx);
      const hydratedDays: PlanDay[] = [];
      const allErrors: string[] = [];
      let totalResolved = 0;

      for (const rawDay of args.updatedDays as unknown as RawDayInput[]) {
        const checked = validateAndHydrateDay(rawDay, evidence);
        if (!checked.ok) {
          allErrors.push(...checked.errors.map((e) => `${rawDay.dayNumber}日目: ${e}`));
        } else {
          hydratedDays.push(checked.day);
          totalResolved += checked.resolvedCount;
        }
      }

      if (allErrors.length > 0 || hydratedDays.length === 0) {
        return {
          output: [
            {
              type: "text",
              text: `proposePlanEdit 検証エラー:\n- ${allErrors.join("\n- ")}`,
            },
          ],
          structuredOutput: { accepted: false },
          isError: true,
          details: { accepted: false, errors: allErrors },
        };
      }

      await api.commit(async (tx) => {
        const doc = await tx.doc(OutputContractDoc, api.conversationId);
        doc.pendingEdit = {
          summary: args.summary,
          targetDays: uniqueTargets,
          updatedDays: hydratedDays as unknown as JsonValue,
          unresolvedEvidenceIds: [],
          recordedAt: api.now(),
        };
      }, ctx);

      const ack = {
        accepted: true,
        targetDays: uniqueTargets,
        itemCount: hydratedDays.reduce((acc, d) => acc + d.items.length, 0),
        resolvedEvidenceCount: totalResolved,
      };
      return {
        output: [{ type: "text", text: JSON.stringify(ack) }],
        structuredOutput: ack,
        details: ack,
        control: { terminate: true },
      };
    },
  });

  return [finalizeDay, proposePlanEdit] as unknown as ToolRegistration[];
}

/**
 * 結果出力契約（`finalizeDay` / `proposePlanEdit`）と `onYield` ツール強制フックを束ねる拡張（#127）。
 *
 * - 計画生成セッション（`planning`）で `finalizeDay` を呼ばずに平文で終了しようとした場合、
 *   `onYield` が `{ kind: "continue", continue: ... }` を返して構造化ツール呼び出しを強制する。
 * - `googleSearch` Grounding は使用せず、8 ドメインツール＋Evidence Store に統一する。
 */
export function createOutputContractExtension(options: {
  readonly getSessionRole: () => PiSessionRole;
}): Extension {
  return defineExtension({
    name: "tabidice.output-contract",
    tools: buildOutputContractTools(),
    hooks: [
      hook(GenerationTask, {
        async onYield(_answer, api, ctx) {
          if (options.getSessionRole() !== "planning") return undefined;
          const doc = await api.snapshot(OutputContractDoc, api.conversationId, ctx);
          if (doc?.finalizedDay) return undefined;
          return {
            kind: "continue",
            continue:
              "旅程がまだ確定されていません。平文で終了せず、必ず `finalizeDay` ツールを呼び出して当日の構造化旅程を確定してください。",
          };
        },
      }),
    ],
  });
}
