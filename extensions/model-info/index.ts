import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  emptyModelInfoState,
  MODEL_INFO_CHANNEL,
  REFRESH_CHANNEL,
} from "../shared/dashboard-state.ts";

const CHARS_PER_ESTIMATED_TOKEN = 4;
const LIVE_UPDATE_INTERVAL_MS = 200;
const CODEX_USAGE_REFRESH_MS = 5 * 60 * 1000;

interface CodexLimitInfo {
  usedPercent: number | null;
  resetsAt: number | null;
  planType: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function numberValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function readCodexAuth() {
  const text = await readFile(join(homedir(), ".codex", "auth.json"), "utf8");
  const auth = JSON.parse(text) as unknown;
  if (!isRecord(auth) || !isRecord(auth.tokens)) return null;

  const accessToken = auth.tokens.access_token;
  const accountId = auth.tokens.account_id;
  if (typeof accessToken !== "string" || typeof accountId !== "string") {
    return null;
  }

  return { accessToken, accountId };
}

async function fetchCodexLimit(): Promise<CodexLimitInfo | null> {
  const auth = await readCodexAuth();
  if (!auth) return null;

  const response = await fetch("https://chatgpt.com/backend-api/wham/usage", {
    headers: {
      Authorization: `Bearer ${auth.accessToken}`,
      "chatgpt-account-id": auth.accountId,
      "User-Agent": "pi",
      originator: "pi",
    },
  });
  if (!response.ok) return null;

  const body = (await response.json()) as unknown;
  if (!isRecord(body)) return null;

  const rateLimit = body.rate_limit;
  const primaryWindow = isRecord(rateLimit)
    ? rateLimit.primary_window
    : undefined;
  const window = isRecord(primaryWindow) ? primaryWindow : undefined;
  const planType = typeof body.plan_type === "string" ? body.plan_type : null;

  return {
    usedPercent: numberValue(window?.used_percent),
    resetsAt: numberValue(window?.reset_at),
    planType,
  };
}

function createUsageTotals() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    cost: 0,
  };
}

function addUsage(
  totals: ReturnType<typeof createUsageTotals>,
  usage: Usage | undefined,
) {
  if (!usage) return;

  totals.inputTokens += usage.input;
  totals.outputTokens += usage.output;
  totals.cacheReadTokens += usage.cacheRead;
  totals.cacheWriteTokens += usage.cacheWrite;
  totals.totalTokens += usage.totalTokens;
  totals.cost += usage.cost.total;
}

function getSessionUsage(ctx: ExtensionContext) {
  const totals = createUsageTotals();

  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry.type === "message") {
      if (entry.message.role === "assistant")
        addUsage(totals, entry.message.usage);
      if (entry.message.role === "toolResult")
        addUsage(totals, entry.message.usage);
    }

    if (entry.type === "compaction" || entry.type === "branch_summary") {
      addUsage(totals, entry.usage);
    }
  }

  return totals;
}

function formatDuration(seconds: number) {
  if (seconds <= 0) return "now";
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${Math.max(1, minutes)}m`;
}

function formatCodexLimit(limit: CodexLimitInfo) {
  if (limit.usedPercent === null) return "Codex usage limit is unavailable.";

  const left = Math.max(0, 100 - limit.usedPercent);
  const plan = limit.planType ? `${limit.planType} plan · ` : "";
  const reset = limit.resetsAt
    ? ` · resets in ${formatDuration(limit.resetsAt - Date.now() / 1000)}`
    : "";

  return `Codex usage: ${plan}${Math.round(left)}% left (${Math.round(limit.usedPercent)}% used)${reset}`;
}

function estimateContentTokens(characters: number) {
  return Math.ceil(characters / CHARS_PER_ESTIMATED_TOKEN);
}

export default function modelInfo(pi: ExtensionAPI) {
  let state = emptyModelInfoState();
  let contentStreamStart: number | null = null;
  let lastContentDeltaAt: number | null = null;
  let contentCharacters = 0;
  let firstContentDeltaCharacters = 0;
  let contentDeltaCount = 0;
  let sawToolCall = false;
  let runContentTokens = 0;
  let runContentStreamMs = 0;
  let lastLiveUpdate = 0;
  let currentContext: ExtensionContext | undefined;
  let codexRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let codexRefreshInFlight = false;

  const publish = () => pi.events.emit(MODEL_INFO_CHANNEL, { ...state });

  async function refreshCodexLimit() {
    if (codexRefreshInFlight) return;
    codexRefreshInFlight = true;
    try {
      const limit = await fetchCodexLimit();
      if (limit) {
        state = {
          ...state,
          codexLimitUsedPercent: limit.usedPercent,
          codexLimitResetsAt: limit.resetsAt,
          codexPlanType: limit.planType,
        };
        publish();
      }
    } catch {
      // Keep the last known value when Codex auth/network is unavailable.
    } finally {
      codexRefreshInFlight = false;
    }
  }

  function scheduleCodexRefresh() {
    if (codexRefreshTimer) clearTimeout(codexRefreshTimer);
    codexRefreshTimer = setTimeout(() => {
      void refreshCodexLimit();
      scheduleCodexRefresh();
    }, CODEX_USAGE_REFRESH_MS);
  }

  function refresh(ctx: ExtensionContext) {
    currentContext = ctx;
    const model = ctx.model;
    const usage = ctx.getContextUsage();
    const sessionUsage = getSessionUsage(ctx);

    state = {
      ...state,
      provider: model?.provider ?? "",
      modelId: model?.id ?? "no-model",
      modelName: model?.name ?? model?.id ?? "No model",
      thinking: model?.reasoning ? pi.getThinkingLevel() : "off",
      contextTokens: usage?.tokens ?? null,
      contextWindow: usage?.contextWindow ?? model?.contextWindow ?? 0,
      contextPercent: usage?.percent ?? null,
      ...sessionUsage,
    };
    publish();
  }

  function resetMessageTracking() {
    contentStreamStart = null;
    lastContentDeltaAt = null;
    contentCharacters = 0;
    firstContentDeltaCharacters = 0;
    contentDeltaCount = 0;
    sawToolCall = false;
    lastLiveUpdate = 0;
  }

  pi.events.on(REFRESH_CHANNEL, () => {
    if (currentContext) refresh(currentContext);
  });

  pi.registerCommand("usage", {
    description: "Show Codex account usage limit",
    handler: async (_args, ctx) => {
      try {
        const limit = await fetchCodexLimit();
        if (!limit) {
          ctx.ui.notify("Codex usage limit is unavailable.", "warning");
          return;
        }

        state = {
          ...state,
          codexLimitUsedPercent: limit.usedPercent,
          codexLimitResetsAt: limit.resetsAt,
          codexPlanType: limit.planType,
        };
        publish();
        ctx.ui.notify(formatCodexLimit(limit), "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Failed to fetch Codex usage: ${message}`, "warning");
      }
    },
  });

  pi.on("session_start", (_event, ctx) => {
    resetMessageTracking();
    runContentTokens = 0;
    runContentStreamMs = 0;
    state = { ...state, tokensPerSecond: null, generating: false };
    refresh(ctx);
    void refreshCodexLimit();
    scheduleCodexRefresh();
  });

  pi.on("model_select", (event, ctx) => {
    state = {
      ...state,
      provider: event.model.provider,
      modelId: event.model.id,
      modelName: event.model.name,
      thinking: event.model.reasoning ? pi.getThinkingLevel() : "off",
      contextWindow: event.model.contextWindow,
    };
    refresh(ctx);
  });

  pi.on("thinking_level_select", (event) => {
    state = { ...state, thinking: event.level };
    publish();
  });

  pi.on("agent_start", (_event, ctx) => {
    runContentTokens = 0;
    runContentStreamMs = 0;
    resetMessageTracking();
    state = { ...state, tokensPerSecond: null, generating: true };
    refresh(ctx);
  });

  pi.on("message_start", (event) => {
    if (event.message.role === "assistant") resetMessageTracking();
  });

  pi.on("message_update", (event) => {
    if (event.message.role !== "assistant") return;

    const streamEvent = event.assistantMessageEvent;
    if (streamEvent.type === "toolcall_delta") {
      sawToolCall = true;
      return;
    }
    if (
      streamEvent.type !== "text_delta" &&
      streamEvent.type !== "thinking_delta"
    )
      return;
    if (!streamEvent.delta) return;

    const now = Date.now();
    if (contentStreamStart === null) {
      contentStreamStart = now;
      firstContentDeltaCharacters = streamEvent.delta.length;
    }
    lastContentDeltaAt = now;
    contentCharacters += streamEvent.delta.length;
    contentDeltaCount += 1;

    const elapsedMs = now - contentStreamStart;
    const streamedCharacters = contentCharacters - firstContentDeltaCharacters;
    if (
      contentDeltaCount < 2 ||
      elapsedMs <= 0 ||
      streamedCharacters <= 0 ||
      now - lastLiveUpdate < LIVE_UPDATE_INTERVAL_MS
    ) {
      return;
    }
    lastLiveUpdate = now;

    state = {
      ...state,
      tokensPerSecond:
        estimateContentTokens(streamedCharacters) / (elapsedMs / 1000),
    };
    publish();
  });

  pi.on("message_end", (event, ctx) => {
    if (event.message.role !== "assistant") return;

    sawToolCall ||= event.message.content.some(
      (block) => block.type === "toolCall",
    );

    if (contentStreamStart !== null && contentCharacters > 0) {
      const streamEnd = lastContentDeltaAt ?? contentStreamStart;
      const streamMs = streamEnd - contentStreamStart;
      const estimatedFirstDeltaTokens = estimateContentTokens(
        firstContentDeltaCharacters,
      );
      // Measure tokens received after the first content event over the interval
      // from the first event to the last. This avoids counting an initial chunk
      // as if it were generated instantaneously at t=0.
      const streamedTokens =
        !sawToolCall && event.message.usage.output > 0
          ? Math.max(0, event.message.usage.output - estimatedFirstDeltaTokens)
          : Math.max(
              0,
              estimateContentTokens(contentCharacters) -
                estimatedFirstDeltaTokens,
            );

      // A single event or a sub-50ms burst has no useful observable cadence.
      if (contentDeltaCount >= 2 && streamMs >= 50 && streamedTokens > 0) {
        runContentTokens += streamedTokens;
        runContentStreamMs += streamMs;
        state = {
          ...state,
          tokensPerSecond: runContentTokens / (runContentStreamMs / 1000),
        };
      }
    }

    resetMessageTracking();
    refresh(ctx);
  });

  pi.on("turn_end", (_event, ctx) => refresh(ctx));

  pi.on("agent_settled", (_event, ctx) => {
    state = { ...state, generating: false };
    refresh(ctx);
  });

  pi.on("session_shutdown", () => {
    currentContext = undefined;
    if (codexRefreshTimer) clearTimeout(codexRefreshTimer);
    codexRefreshTimer = undefined;
  });
}
