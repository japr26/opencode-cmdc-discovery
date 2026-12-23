import { Model, Plugin, Provider } from "@opencode/plugin";
import {
  API_BASE_URL,
  MODELS_URL,
  PACKAGE_CHAT,
  buildInventory,
  parseModelsResponse,
  type LiveModel,
} from "./mapping.ts";
import { MODELS_DEV_URL, buildReasoningIndex, type ReasoningIndex } from "./reasoning.ts";
import { buildCapabilityIndex, type CapabilityIndex } from "./capabilities.ts";

const PLUGIN_ID = "commandcode.live-models";
const PROVIDER_ID = Provider.ID.make("commandcode");
const REQUEST_TIMEOUT_MS = 15_000;
const MODELS_DEV_TIMEOUT_MS = 30_000;
const DEFAULT_REFRESH_MINUTES = 60;
const DEFAULT_MODELS_DEV_REFRESH_HOURS = 6;

function readRefreshMinutes(options: Readonly<Record<string, unknown>>): number {
  const raw = options?.refreshMinutes;
  if (raw === false) return 0;
  const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return DEFAULT_REFRESH_MINUTES;
  return value;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "false" || normalized === "0") return false;
    if (normalized === "true" || normalized === "1") return true;
  }
  return fallback;
}

function readModelsDevRefreshHours(options: Readonly<Record<string, unknown>>): number {
  const raw = options?.modelsDevRefreshHours;
  if (raw === false || raw === 0 || raw === "0") return 0;
  const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return DEFAULT_MODELS_DEV_REFRESH_HOURS;
  }
  return value;
}

async function fetchLiveModels(signal: AbortSignal): Promise<LiveModel[]> {
  const response = await fetch(MODELS_URL, {
    headers: { accept: "application/json" },
    signal,
  });
  if (!response.ok) {
    throw new Error(`GET ${MODELS_URL} failed with HTTP ${response.status}`);
  }
  return parseModelsResponse(await response.json());
}

async function fetchModelsDev(signal: AbortSignal): Promise<unknown> {
  const response = await fetch(MODELS_DEV_URL, {
    headers: { accept: "application/json" },
    signal,
  });
  if (!response.ok) {
    throw new Error(`GET ${MODELS_DEV_URL} failed with HTTP ${response.status}`);
  }
  return response.json();
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const refreshMinutes = readRefreshMinutes(ctx.options);
    const inferReasoning = readBoolean(ctx.options?.inferReasoning, true);
    const inferCapabilities = readBoolean(ctx.options?.inferCapabilities, true);
    const modelsDevRefreshHours = readModelsDevRefreshHours(ctx.options);
    const modelsDevRefreshMs =
      modelsDevRefreshHours === 0 ? Number.POSITIVE_INFINITY : modelsDevRefreshHours * 60 * 60 * 1000;

    // Capture the existing OpenCode catalog metadata before replacing the inventory.
    // A provider transform exposes the immutable source definitions (including models.dev data).
    const baseline = new Map<string, Model.Info>();
    const capture = await ctx.provider.transform((editor) => {
      const record = editor.get(PROVIDER_ID);
      if (!record) return;
      for (const [id, model] of record.models) baseline.set(id, model);
    });
    try {
      await ctx.model.list();
    } catch (error) {
      console.warn(`[${PLUGIN_ID}] could not read catalog baseline:`, error);
    }
    await capture.dispose();

    let latest: Model.Info[] = [...baseline.values()];
    let hasLiveInventory = false;
    let disposed = false;
    let refreshing = false;
    let activeAbort: AbortController | undefined;

    let modelsDevIndex: ReasoningIndex | undefined;
    let capabilityIndex: CapabilityIndex | undefined;
    let modelsDevFetchedAt = 0;
    let modelsDevRefreshing = false;
    let modelsDevAbort: AbortController | undefined;

    const ensureModelsDevIndex = async (): Promise<void> => {
      if (!inferReasoning && !inferCapabilities) return;
      const now = Date.now();
      if ((!inferReasoning || modelsDevIndex) && (!inferCapabilities || capabilityIndex) && now - modelsDevFetchedAt < modelsDevRefreshMs) return;
      if (modelsDevRefreshing) return;

      modelsDevRefreshing = true;
      const controller = new AbortController();
      modelsDevAbort = controller;
      const timeout = setTimeout(() => controller.abort(), MODELS_DEV_TIMEOUT_MS);
      try {
        const payload = await fetchModelsDev(controller.signal);
        if (inferReasoning) modelsDevIndex = buildReasoningIndex(payload);
        if (inferCapabilities) capabilityIndex = buildCapabilityIndex(payload);
        modelsDevFetchedAt = Date.now();
        console.log(
          `[${PLUGIN_ID}] models.dev indexes ready (reasoning=${modelsDevIndex?.size ?? 0}, capabilities=${capabilityIndex?.size ?? 0} lookup keys)`,
        );
      } catch (error) {
        if (!disposed) {
          const fallback = modelsDevIndex || capabilityIndex ? "keeping previous index" : "using family rules only";
          console.warn(
            `[${PLUGIN_ID}] models.dev lookup unavailable (${fallback}): ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      } finally {
        clearTimeout(timeout);
        if (modelsDevAbort === controller) modelsDevAbort = undefined;
        modelsDevRefreshing = false;
      }
    };

    const refresh = async (): Promise<boolean> => {
      if (disposed || refreshing) return false;
      refreshing = true;
      const controller = new AbortController();
      activeAbort = controller;
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const [live] = await Promise.all([fetchLiveModels(controller.signal), ensureModelsDevIndex()]);
        const inventory = buildInventory(PROVIDER_ID, live, baseline, {
          inferReasoning,
          reasoningIndex: modelsDevIndex,
          inferCapabilities,
          capabilityIndex,
        });
        if (inventory.models.length === 0) {
          throw new Error("CommandCode returned no models with a supported endpoint");
        }
        latest = inventory.models;
        hasLiveInventory = true;
        console.log(
          `[${PLUGIN_ID}] discovered ${latest.length} models (responses=${inventory.counts.responses}, chat=${inventory.counts.chat}, messages=${inventory.counts.messages}, skipped=${inventory.counts.skipped})`,
        );
        if (inventory.reasoning.length > 0) {
          const details = inventory.reasoning
            .map((item) => `${item.modelId} [${item.levels.join("/")}] (${item.source})`)
            .join("; ");
          console.log(`[${PLUGIN_ID}] inferred effort for ${inventory.reasoning.length} new model(s): ${details}`);
        }
        if (inventory.capabilities.length > 0) {
          const details = inventory.capabilities
            .map((item) => `${item.modelId} [${item.inputs.join("/")}] (${item.source})`)
            .join("; ");
          console.log(`[${PLUGIN_ID}] enriched capabilities for ${inventory.capabilities.length} model(s): ${details}`);
        }
        if (inventory.skipped.length > 0) {
          console.warn(`[${PLUGIN_ID}] skipped models without a supported endpoint: ${inventory.skipped.join(", ")}`);
        }
        return true;
      } catch (error) {
        if (!disposed) {
          const fallback = hasLiveInventory ? "keeping last live inventory" : "keeping catalog baseline";
          console.warn(
            `[${PLUGIN_ID}] discovery failed (${fallback}): ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        return false;
      } finally {
        clearTimeout(timeout);
        if (activeAbort === controller) activeAbort = undefined;
        refreshing = false;
      }
    };

    const initialOk = await refresh();

    const registration = await ctx.provider.transform((editor) => {
      if (editor.get(PROVIDER_ID)) {
        editor.models.set(PROVIDER_ID, latest);
        return;
      }

      const info = {
        ...Provider.Info.empty(PROVIDER_ID),
        name: "CommandCode",
        activation: "enabled" as const,
        package: PACKAGE_CHAT,
        settings: { baseURL: API_BASE_URL },
      };
      editor.add({ info, models: latest });
    });

    let interval: ReturnType<typeof setInterval> | undefined;
    if (refreshMinutes > 0) {
      interval = setInterval(() => {
        void (async () => {
          const ok = await refresh();
          if (ok && !disposed) {
            try {
              await ctx.provider.reload();
            } catch (error) {
              console.warn(`[${PLUGIN_ID}] provider reload failed:`, error);
            }
          }
        })();
      }, refreshMinutes * 60_000);
    }

    if (!initialOk) {
      console.warn(`[${PLUGIN_ID}] initial live discovery failed; using the catalog baseline until the next refresh`);
    }
    if (refreshMinutes > 0) {
      console.log(`[${PLUGIN_ID}] refreshing every ${refreshMinutes} minute(s)`);
    } else {
      console.log(`[${PLUGIN_ID}] periodic refresh disabled`);
    }
    if (inferReasoning || inferCapabilities) {
      console.log(
        `[${PLUGIN_ID}] models.dev enrichment enabled (reasoning=${
          inferReasoning ? "on" : "off"
        }, capabilities=${inferCapabilities ? "on" : "off"}, refresh: ${
          modelsDevRefreshHours === 0 ? "startup only" : `every ${modelsDevRefreshHours} hour(s)`
        })`,
      );
    } else {
      console.log(`[${PLUGIN_ID}] models.dev enrichment disabled`);
    }

    return async () => {
      disposed = true;
      if (interval) clearInterval(interval);
      activeAbort?.abort();
      modelsDevAbort?.abort();
      await registration.dispose();
    };
  },
});
