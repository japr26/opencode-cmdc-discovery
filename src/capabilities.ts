import { normalizeModelKey } from "./reasoning.ts";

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

export interface CapabilityCandidate {
  providerID: string;
  modelID: string;
  canonicalModelID?: string;
  inputs: string[];
  outputs: string[];
  tools?: boolean;
}

export type CapabilityIndex = ReadonlyMap<string, readonly CapabilityCandidate[]>;

export interface CapabilityInference {
  inputs: string[];
  outputs: string[];
  tools?: boolean;
  source: string;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

/**
 * Build a lookup index from https://models.dev/api.json with the input/output
 * modalities advertised by upstream and trusted providers. CommandCode and generic
 * gateways are skipped so stale gateway metadata cannot mask upstream capabilities.
 */
export function buildCapabilityIndex(payload: unknown): CapabilityIndex {
  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid models.dev payload: expected an object");
  }

  const index = new Map<string, CapabilityCandidate[]>();
  for (const [providerID, provider] of Object.entries(payload as Record<string, unknown>)) {
    const providerKey = providerID.toLowerCase();
    if (providerKey === "commandcode") continue;
    if (!provider || typeof provider !== "object") continue;
    const models = (provider as { models?: unknown }).models;
    if (!models || typeof models !== "object") continue;

    for (const [modelID, rawModel] of Object.entries(models as Record<string, unknown>)) {
      if (!rawModel || typeof rawModel !== "object") continue;
      const model = rawModel as Record<string, unknown>;
      const modalities =
        model.modalities && typeof model.modalities === "object"
          ? (model.modalities as Record<string, unknown>)
          : undefined;
      const inputs = new Set(stringArray(modalities?.input));
      const outputs = new Set(stringArray(modalities?.output));
      if (model.attachment === true && inputs.size > 0) inputs.add("image");
      if (inputs.size === 0) continue;
      if (outputs.size === 0) outputs.add("text");

      const canonicalModelID = typeof model.canonical_model_id === "string" ? model.canonical_model_id : undefined;
      const candidate: CapabilityCandidate = {
        providerID,
        modelID,
        canonicalModelID,
        inputs: [...inputs],
        outputs: [...outputs],
        tools: typeof model.tool_call === "boolean" ? model.tool_call : undefined,
      };

      const keys = new Set<string>([normalizeModelKey(modelID)]);
      if (canonicalModelID) keys.add(normalizeModelKey(canonicalModelID));
      for (const key of keys) {
        if (!key) continue;
        const existing = index.get(key);
        if (!existing) {
          index.set(key, [candidate]);
        } else if (!existing.some((entry) => entry.providerID === candidate.providerID && entry.modelID === candidate.modelID)) {
          existing.push(candidate);
        }
      }
    }
  }
  return index;
}

function canonicalOwner(candidate: CapabilityCandidate): string | undefined {
  if (!candidate.canonicalModelID) return undefined;
  const slash = candidate.canonicalModelID.indexOf("/");
  return (slash >= 0 ? candidate.canonicalModelID.slice(0, slash) : candidate.canonicalModelID).toLowerCase();
}

/** Pick capabilities from models.dev, preferring canonical owners and trusted providers. */
export function lookupCapabilities(index: CapabilityIndex | undefined, modelID: string): CapabilityInference | undefined {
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
    .filter((entry): entry is { candidate: CapabilityCandidate; score: number } => entry !== undefined)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.candidate.providerID.localeCompare(b.candidate.providerID) ||
        a.candidate.modelID.localeCompare(b.candidate.modelID),
    );

  const best = scored[0]?.candidate;
  if (!best) return undefined;
  return {
    inputs: [...best.inputs],
    outputs: [...best.outputs],
    tools: best.tools,
    source: `models.dev:${best.providerID}`,
  };
}
