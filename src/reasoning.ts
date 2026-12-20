import { Model } from "@opencode/plugin";
import type { Protocol } from "./mapping.ts";

export const MODELS_DEV_URL = "https://models.dev/api.json";
export const EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

const EFFORT_SET = new Set<string>(EFFORT_LEVELS);

// Prefer canonical model owners and well-known upstream providers over generic gateways.
const TRUSTED_PROVIDER_ORDER = [
  "openai",
  "anthropic",
  "google",
  "deepseek",
  "xai",
  "mistral",
  "alibaba",
  "zhipuai",
  "zai",
  "minimax",
  "minimax-cn",
  "stepfun",
  "thinkingmachines",
  "subq",
  "meta",
  "amazon-bedrock",
  "opencode",
  "opencode-go",
] as const;
const TRUSTED_PROVIDERS = new Set<string>(TRUSTED_PROVIDER_ORDER);

export interface EffortCandidate {
  providerID: string;
  modelID: string;
  canonicalModelID?: string;
  levels: EffortLevel[];
}

export type ReasoningIndex = ReadonlyMap<string, readonly EffortCandidate[]>;

export interface ReasoningInference {
  levels: EffortLevel[];
  source: string;
}

export interface FamilyRule {
  id: string;
  pattern: RegExp;
  levels: readonly EffortLevel[];
}

/**
 * Family-level fallbacks, used only when no trusted models.dev entry exists.
 * Keep these versioned here and cover only well-established reasoning ladders.
 */
export const FAMILY_RULES: readonly FamilyRule[] = [
  {
    id: "claude-5",
    pattern: /^(?:[^/]+\/)?claude-(?:opus|sonnet|fable|haiku)-5(?:[.-]|$)/i,
    levels: ["low", "medium", "high", "xhigh", "max"],
  },
  {
    id: "gpt-6",
    pattern: /^(?:[^/]+\/)?gpt-6(?:[.-]|$)/i,
    levels: ["low", "medium", "high", "xhigh", "max"],
  },
  {
    id: "glm-5",
    pattern: /^(?:[^/]+\/)?glm-5(?:[.-]|$)/i,
    levels: ["low", "high", "max"],
  },
  {
    id: "deepseek-v4",
    pattern: /^(?:[^/]+\/)?deepseek-v4(?:[.-]|$)/i,
    levels: ["low", "high", "max"],
  },
  {
    id: "gemini",
    pattern: /^(?:[^/]+\/)?gemini-(?:3\.[5-9]|4(?:\.\d+)?|helium|carbon|neon|argon)(?:[.-]|$)/i,
    levels: ["low", "medium", "high"],
  },
  {
    id: "kimi-k3",
    pattern: /^(?:[^/]+\/)?kimi-k3(?:[.-]|$)/i,
    levels: ["low", "high", "max"],
  },
  {
    id: "muse",
    pattern: /^(?:[^/]+\/)?muse-(?:ember|spark|wonder)/i,
    levels: ["low", "medium", "high", "xhigh", "max"],
  },
];

/** Normalize a model ID or canonical_model_id for cross-provider matching. */
export function normalizeModelKey(value: string): string {
  const lower = value.trim().toLowerCase();
  const slash = lower.indexOf("/");
  const stem = slash >= 0 ? lower.slice(slash + 1) : lower;
  return stem.replace(/[^a-z0-9]/g, "");
}

function extractEffortLevels(model: Record<string, unknown>): EffortLevel[] {
  const options = model.reasoning_options;
  if (!Array.isArray(options)) return [];

  const found = new Set<string>();
  for (const option of options) {
    if (!option || typeof option !== "object") continue;
    const raw = option as Record<string, unknown>;
    if (raw.type !== "effort" || !Array.isArray(raw.values)) continue;
    for (const value of raw.values) {
      if (typeof value === "string") found.add(value);
    }
  }

  return EFFORT_LEVELS.filter((level) => found.has(level));
}

function addCandidate(index: Map<string, EffortCandidate[]>, key: string, candidate: EffortCandidate): void {
  if (!key) return;
  const existing = index.get(key);
  if (!existing) {
    index.set(key, [candidate]);
    return;
  }
  if (existing.some((entry) => entry.providerID === candidate.providerID && entry.modelID === candidate.modelID)) return;
  existing.push(candidate);
}

/**
 * Build a lookup index from https://models.dev/api.json. Only models with effort
 * options are indexed, under both their own ID and canonical_model_id.
 */
export function buildReasoningIndex(payload: unknown): ReasoningIndex {
  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid models.dev payload: expected an object");
  }

  const index = new Map<string, EffortCandidate[]>();
  for (const [providerID, provider] of Object.entries(payload as Record<string, unknown>)) {
    if (providerID.toLowerCase() === "commandcode") continue;
    if (!provider || typeof provider !== "object") continue;
    const models = (provider as { models?: unknown }).models;
    if (!models || typeof models !== "object") continue;

    for (const [modelID, rawModel] of Object.entries(models as Record<string, unknown>)) {
      if (!rawModel || typeof rawModel !== "object") continue;
      const model = rawModel as Record<string, unknown>;
      const levels = extractEffortLevels(model);
      if (levels.length === 0) continue;

      const canonicalModelID = typeof model.canonical_model_id === "string" ? model.canonical_model_id : undefined;
      const candidate: EffortCandidate = {
        providerID,
        modelID,
        canonicalModelID,
        levels,
      };

      const keys = new Set<string>([normalizeModelKey(modelID)]);
      if (canonicalModelID) keys.add(normalizeModelKey(canonicalModelID));
      for (const key of keys) addCandidate(index, key, candidate);
    }
  }
  return index;
}

function canonicalOwner(candidate: EffortCandidate): string | undefined {
  if (!candidate.canonicalModelID) return undefined;
  const slash = candidate.canonicalModelID.indexOf("/");
  return (slash >= 0 ? candidate.canonicalModelID.slice(0, slash) : candidate.canonicalModelID).toLowerCase();
}

/** Pick effort levels from models.dev, preferring canonical owners and trusted providers. */
export function lookupEffort(index: ReasoningIndex | undefined, modelID: string): ReasoningInference | undefined {
  if (!index) return undefined;
  const candidates = index.get(normalizeModelKey(modelID));
  if (!candidates || candidates.length === 0) return undefined;

  const scored = candidates
    .map((candidate) => {
      const provider = candidate.providerID.toLowerCase();
      const owner = canonicalOwner(candidate);
      const isOwner = owner !== undefined && owner === provider;
      const trustedIndex = TRUSTED_PROVIDER_ORDER.indexOf(provider as (typeof TRUSTED_PROVIDER_ORDER)[number]);
      if (!isOwner && !TRUSTED_PROVIDERS.has(provider)) return undefined;

      const score = (isOwner ? 10_000 : 0) + (trustedIndex >= 0 ? 500 - trustedIndex * 10 : 0);
      return { candidate, score };
    })
    .filter((entry): entry is { candidate: EffortCandidate; score: number } => entry !== undefined)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.candidate.providerID.localeCompare(b.candidate.providerID) ||
        a.candidate.modelID.localeCompare(b.candidate.modelID),
    );

  const best = scored[0]?.candidate;
  if (!best) return undefined;
  return {
    levels: [...best.levels],
    source: `models.dev:${best.providerID}`,
  };
}

/** Apply versioned family rules only when cross-provider lookup did not answer. */
export function matchFamilyRule(modelID: string): ReasoningInference | undefined {
  for (const rule of FAMILY_RULES) {
    if (rule.pattern.test(modelID)) {
      return { levels: [...rule.levels], source: `family-rule:${rule.id}` };
    }
  }
  return undefined;
}

export function inferEffort(
  modelID: string,
  index: ReasoningIndex | undefined,
): ReasoningInference | undefined {
  return lookupEffort(index, modelID) ?? matchFamilyRule(modelID);
}

/** Build OpenCode variants in the protocol-specific shape. */
export function buildEffortVariants(protocol: Protocol, levels: readonly EffortLevel[]): Model.Info["variants"] {
  const variants = levels.map((level) => {
    if (protocol === "messages") {
      return {
        id: level,
        settings: {
          thinking: { type: "adaptive", display: "summarized" },
          effort: level,
        },
      };
    }
    return {
      id: level,
      settings: { reasoningEffort: level },
    };
  });
  return variants as unknown as Model.Info["variants"];
}
