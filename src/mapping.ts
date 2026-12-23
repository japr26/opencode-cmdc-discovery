import { Model, Provider } from "@opencode/plugin";
import { buildEffortVariants, inferEffort, type ReasoningIndex } from "./reasoning.ts";
import { lookupCapabilities, type CapabilityIndex } from "./capabilities.ts";

type MutableModel = { -readonly [K in keyof Model.Info]: Model.Info[K] };

export const API_BASE_URL = "https://api.commandcode.ai/provider/v1";
export const MODELS_URL = `${API_BASE_URL}/models`;

export const PACKAGE_RESPONSES = "@opencode/ai/providers/openai-compatible/responses";
export const PACKAGE_CHAT = "@opencode/ai/providers/openai-compatible";
export const PACKAGE_MESSAGES = "@opencode/ai/providers/anthropic-compatible";

export type Protocol = "responses" | "chat" | "messages";

export const PROTOCOL_PACKAGE: Record<Protocol, string> = {
  responses: PACKAGE_RESPONSES,
  chat: PACKAGE_CHAT,
  messages: PACKAGE_MESSAGES,
};

export interface LiveModel {
  id: string;
  name?: string;
  context_length?: number;
  supported_endpoints?: string[];
}

export interface InventoryCounts {
  responses: number;
  chat: number;
  messages: number;
  skipped: number;
}

export interface ReasoningAssignment {
  modelId: string;
  source: string;
  levels: string[];
}

export interface CapabilityAssignment {
  modelId: string;
  source: string;
  inputs: string[];
}

export interface BuildOptions {
  inferReasoning?: boolean;
  reasoningIndex?: ReasoningIndex;
  inferCapabilities?: boolean;
  capabilityIndex?: CapabilityIndex;
}

export interface InventoryResult {
  models: Model.Info[];
  counts: InventoryCounts;
  skipped: string[];
  reasoning: ReasoningAssignment[];
  capabilities: CapabilityAssignment[];
}

/** Choose exactly one OpenCode runtime package per model from CommandCode's supported endpoints. */
export function protocolFor(endpoints: readonly string[] | undefined): Protocol | undefined {
  if (!endpoints || endpoints.length === 0) return undefined;
  const supported = new Set(endpoints);
  if (supported.has("/responses")) return "responses";
  if (supported.has("/chat/completions")) return "chat";
  if (supported.has("/messages")) return "messages";
  return undefined;
}

export function packageFor(protocol: Protocol): string {
  return PROTOCOL_PACKAGE[protocol];
}

/** Validate and normalize the CommandCode `/provider/v1/models` response. */
export function parseModelsResponse(payload: unknown): LiveModel[] {
  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid models payload: expected an object");
  }
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) {
    throw new Error("Invalid models payload: missing data array");
  }

  const models: LiveModel[] = [];
  const seen = new Set<string>();
  for (const entry of data) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id || seen.has(id)) continue;

    const endpoints = Array.isArray(raw.supported_endpoints)
      ? raw.supported_endpoints.filter((value): value is string => typeof value === "string")
      : undefined;

    const model: LiveModel = { id, supported_endpoints: endpoints };
    if (typeof raw.name === "string" && raw.name.trim()) model.name = raw.name.trim();
    if (
      typeof raw.context_length === "number" &&
      Number.isFinite(raw.context_length) &&
      raw.context_length > 0
    ) {
      model.context_length = Math.floor(raw.context_length);
    }

    seen.add(id);
    models.push(model);
  }
  return models;
}

/**
 * Build the complete model inventory. Catalog metadata is preserved for known models;
 * models that only exist on CommandCode get conservative OpenCode defaults.
 */
export function buildInventory(
  providerID: Provider.ID,
  live: readonly LiveModel[],
  baseline: ReadonlyMap<string, Model.Info>,
  options: BuildOptions = {},
): InventoryResult {
  const models: Model.Info[] = [];
  const counts: InventoryCounts = { responses: 0, chat: 0, messages: 0, skipped: 0 };
  const skipped: string[] = [];
  const reasoning: ReasoningAssignment[] = [];
  const capabilities: CapabilityAssignment[] = [];
  const inferReasoning = options.inferReasoning ?? true;
  const inferCapabilities = options.inferCapabilities ?? true;

  for (const item of live) {
    const protocol = protocolFor(item.supported_endpoints);
    if (!protocol) {
      counts.skipped++;
      skipped.push(item.id);
      continue;
    }

    const existing = baseline.get(item.id);
    const model: MutableModel = existing
      ? (structuredClone(existing) as MutableModel)
      : (Model.Info.default(providerID, Model.ID.make(item.id)) as MutableModel);

    model.id = Model.ID.make(item.id);
    model.modelID = Model.ID.make(item.id);
    model.providerID = providerID;
    model.name = item.name || existing?.name || item.id;
    model.package = packageFor(protocol);
    model.enabled = true;
    model.status = "active";

    if (!existing && item.context_length) {
      model.limit = {
        ...model.limit,
        context: item.context_length,
        output: Math.min(model.limit.output, item.context_length),
      };
    }

    if (inferCapabilities) {
      const inferred = lookupCapabilities(options.capabilityIndex, item.id);
      if (inferred) {
        const target = model.capabilities as { input: string[]; output: string[]; tools: boolean };
        const before = [...target.input];
        for (const modality of inferred.inputs) {
          if (!target.input.includes(modality)) target.input.push(modality);
        }
        for (const modality of inferred.outputs) {
          if (!target.output.includes(modality)) target.output.push(modality);
        }
        if (inferred.tools === true) target.tools = true;
        if (target.input.length !== before.length) {
          capabilities.push({ modelId: item.id, source: inferred.source, inputs: [...target.input] });
        }
      }
    }

    if (!existing && inferReasoning) {
      const effort = inferEffort(item.id, options.reasoningIndex);
      if (effort) {
        model.variants = buildEffortVariants(protocol, effort.levels);
        reasoning.push({ modelId: item.id, source: effort.source, levels: effort.levels });
      }
    }

    models.push(model);
    counts[protocol]++;
  }

  return { models, counts, skipped, reasoning, capabilities };
}
