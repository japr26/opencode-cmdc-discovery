import assert from "node:assert/strict";
import test from "node:test";
import { Model, Provider } from "@opencode/plugin";
import { buildInventory } from "../src/mapping.ts";
import {
  FAMILY_RULES,
  buildEffortVariants,
  buildReasoningIndex,
  inferEffort,
  lookupEffort,
  matchFamilyRule,
  normalizeModelKey,
} from "../src/reasoning.ts";

const providerID = Provider.ID.make("commandcode");
const modelID = (id: string) => Model.ID.make(id);

const modelsDevFixture = {
  openai: {
    models: {
      "gpt-6.3-astra": {
        canonical_model_id: "openai/gpt-6.3-astra",
        reasoning_options: [{ type: "effort", values: ["low", "medium", "high", "xhigh", "max"] }],
      },
      "bogus-model": {
        reasoning_options: [{ type: "effort", values: ["none", "turbo", "max", "low"] }],
      },
    },
  },
  crossmodel: {
    models: {
      "openai/gpt-6.3-astra": {
        canonical_model_id: "openai/gpt-6.3-astra",
        reasoning_options: [{ type: "effort", values: ["low", "high"] }],
      },
    },
  },
  zhipuai: {
    models: {
      "glm-5.4": {
        canonical_model_id: "zhipuai/glm-5.4",
        reasoning_options: [{ type: "effort", values: ["low", "high", "max"] }, { type: "budget_tokens" }],
      },
    },
  },
  llmgateway: {
    models: {
      "glm-5.4": {
        canonical_model_id: "zhipuai/glm-5.4",
        reasoning_options: [{ type: "effort", values: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      },
    },
  },
  kilo: {
    models: {
      "meta/muse-ember": {
        canonical_model_id: "meta/muse-ember-1.0",
        reasoning_options: [{ type: "effort", values: ["minimal", "low", "medium", "high", "xhigh", "max"] }],
      },
    },
  },
  "nano-gpt": {
    models: {
      "glm-5.1": {
        canonical_model_id: "zhipuai/glm-5.1",
        reasoning_options: [{ type: "effort", values: ["none", "high"] }],
      },
    },
  },
  commandcode: {
    models: {
      "should-ignore": {
        reasoning_options: [{ type: "effort", values: ["low"] }],
      },
    },
  },
};

test("normalizeModelKey strips provider prefix, punctuation, and case", () => {
  assert.equal(normalizeModelKey("openai/gpt-6.3-astra"), "gpt63astra");
  assert.equal(normalizeModelKey("GPT-6.3-Astra"), "gpt63astra");
  assert.equal(normalizeModelKey("zai-org/GLM-5.4"), normalizeModelKey("zhipuai/glm-5.4"));
  assert.equal(normalizeModelKey("deepseek/deepseek-v4.1-flash-ultrafast"), "deepseekv41flashultrafast");
});

test("buildReasoningIndex extracts effort levels and ignores malformed data", () => {
  assert.throws(() => buildReasoningIndex(null), /expected an object/);
  const index = buildReasoningIndex(modelsDevFixture);
  assert.ok(index.size > 0);

  // Provider prefix normalization finds the same candidate.
  assert.deepEqual(lookupEffort(index, "openai/gpt-6.3-astra")?.levels, ["low", "medium", "high", "xhigh", "max"]);
  // Safe effort ladder order, filtering "none" and unknown values.
  assert.deepEqual(lookupEffort(index, "bogus-model")?.levels, ["low", "max"]);
  // commandcode entries are not used as cross-provider evidence.
  assert.equal(lookupEffort(index, "should-ignore"), undefined);
});

test("lookupEffort prefers canonical owners and trusted providers over generic gateways", () => {
  const index = buildReasoningIndex(modelsDevFixture);

  const gpt = lookupEffort(index, "gpt-6.3-astra");
  assert.equal(gpt?.source, "models.dev:openai");
  assert.deepEqual(gpt?.levels, ["low", "medium", "high", "xhigh", "max"]);

  const glm54 = lookupEffort(index, "zai-org/GLM-5.4");
  assert.equal(glm54?.source, "models.dev:zhipuai");
  assert.deepEqual(glm54?.levels, ["low", "high", "max"]);

  // Untrusted gateways are ignored, leaving family rules as the fallback.
  assert.equal(lookupEffort(index, "zai-org/GLM-5.1"), undefined);
  assert.equal(lookupEffort(index, "meta/muse-ember"), undefined);
});

test("family rules cover only known reasoning families with conservative ladders", () => {
  assert.deepEqual(matchFamilyRule("gpt-6.3-astra"), {
    levels: ["low", "medium", "high", "xhigh", "max"],
    source: "family-rule:gpt-6",
  });
  assert.deepEqual(matchFamilyRule("zai-org/GLM-5.1"), {
    levels: ["low", "high", "max"],
    source: "family-rule:glm-5",
  });
  assert.deepEqual(matchFamilyRule("deepseek/deepseek-v4.1-flash-ultrafast"), {
    levels: ["low", "high", "max"],
    source: "family-rule:deepseek-v4",
  });
  assert.deepEqual(matchFamilyRule("claude-fable-5-2"), {
    levels: ["low", "medium", "high", "xhigh", "max"],
    source: "family-rule:claude-5",
  });
  assert.deepEqual(matchFamilyRule("google/gemini-helium"), {
    levels: ["low", "medium", "high"],
    source: "family-rule:gemini",
  });
  assert.deepEqual(matchFamilyRule("meta/muse-ember"), {
    levels: ["low", "medium", "high", "xhigh", "max"],
    source: "family-rule:muse",
  });
  assert.equal(matchFamilyRule("Qwen/Qwen3.6-Max-Preview"), undefined);
  assert.equal(matchFamilyRule("stealth/crux-alpha:free"), undefined);
  assert.ok(FAMILY_RULES.length >= 6);
});

test("inferEffort uses models.dev first and family rules second", () => {
  const index = buildReasoningIndex(modelsDevFixture);
  assert.deepEqual(inferEffort("gpt-6.3-astra", index), {
    levels: ["low", "medium", "high", "xhigh", "max"],
    source: "models.dev:openai",
  });
  assert.deepEqual(inferEffort("zai-org/GLM-5.1", index), {
    levels: ["low", "high", "max"],
    source: "family-rule:glm-5",
  });
  assert.equal(inferEffort("stealth/crux-alpha:free", index), undefined);
  assert.deepEqual(inferEffort("gpt-6.3-astra", undefined), {
    levels: ["low", "medium", "high", "xhigh", "max"],
    source: "family-rule:gpt-6",
  });
});

test("buildEffortVariants uses protocol-specific settings", () => {
  assert.deepEqual(buildEffortVariants("responses", ["low", "high"]), [
    { id: "low", settings: { reasoningEffort: "low" } },
    { id: "high", settings: { reasoningEffort: "high" } },
  ]);
  assert.deepEqual(buildEffortVariants("chat", ["low", "high"]), [
    { id: "low", settings: { reasoningEffort: "low" } },
    { id: "high", settings: { reasoningEffort: "high" } },
  ]);
  assert.deepEqual(buildEffortVariants("messages", ["low", "high"]), [
    {
      id: "low",
      settings: { thinking: { type: "adaptive", display: "summarized" }, effort: "low" },
    },
    {
      id: "high",
      settings: { thinking: { type: "adaptive", display: "summarized" }, effort: "high" },
    },
  ]);
});

test("buildInventory infers effort only for models missing from the catalog", () => {
  const index = buildReasoningIndex(modelsDevFixture);
  const known = Model.Info.default(providerID, modelID("known-model")) as any;
  known.variants = [{ id: "catalog-only", settings: { reasoningEffort: "low" } }];
  const baseline = new Map<string, Model.Info>([["known-model", known]]);

  const result = buildInventory(
    providerID,
    [
      { id: "gpt-6.3-astra", supported_endpoints: ["/chat/completions", "/responses"] },
      { id: "claude-fable-5-2", supported_endpoints: ["/messages"] },
      { id: "zai-org/GLM-5.1", supported_endpoints: ["/chat/completions", "/responses"] },
      { id: "stealth/crux-alpha:free", supported_endpoints: ["/chat/completions"] },
      { id: "known-model", supported_endpoints: ["/responses"] },
    ],
    baseline,
    { reasoningIndex: index },
  );

  const byId = new Map<string, Model.Info>(
    result.models.map((model) => [String(model.id), model]),
  );
  assert.deepEqual(byId.get("gpt-6.3-astra")?.variants, [
    { id: "low", settings: { reasoningEffort: "low" } },
    { id: "medium", settings: { reasoningEffort: "medium" } },
    { id: "high", settings: { reasoningEffort: "high" } },
    { id: "xhigh", settings: { reasoningEffort: "xhigh" } },
    { id: "max", settings: { reasoningEffort: "max" } },
  ]);
  assert.deepEqual(byId.get("claude-fable-5-2")?.variants, [
    { id: "low", settings: { thinking: { type: "adaptive", display: "summarized" }, effort: "low" } },
    { id: "medium", settings: { thinking: { type: "adaptive", display: "summarized" }, effort: "medium" } },
    { id: "high", settings: { thinking: { type: "adaptive", display: "summarized" }, effort: "high" } },
    { id: "xhigh", settings: { thinking: { type: "adaptive", display: "summarized" }, effort: "xhigh" } },
    { id: "max", settings: { thinking: { type: "adaptive", display: "summarized" }, effort: "max" } },
  ]);
  assert.deepEqual(byId.get("zai-org/GLM-5.1")?.variants, [
    { id: "low", settings: { reasoningEffort: "low" } },
    { id: "high", settings: { reasoningEffort: "high" } },
    { id: "max", settings: { reasoningEffort: "max" } },
  ]);
  assert.deepEqual(byId.get("stealth/crux-alpha:free")?.variants, []);
  assert.deepEqual(byId.get("known-model")?.variants, [
    { id: "catalog-only", settings: { reasoningEffort: "low" } },
  ]);

  assert.deepEqual(
    result.reasoning.map((entry) => ({ modelId: entry.modelId, source: entry.source })),
    [
      { modelId: "gpt-6.3-astra", source: "models.dev:openai" },
      { modelId: "claude-fable-5-2", source: "family-rule:claude-5" },
      { modelId: "zai-org/GLM-5.1", source: "family-rule:glm-5" },
    ],
  );
});

test("buildInventory can disable effort inference", () => {
  const index = buildReasoningIndex(modelsDevFixture);
  const result = buildInventory(
    providerID,
    [{ id: "gpt-6.3-astra", supported_endpoints: ["/responses"] }],
    new Map(),
    { inferReasoning: false, reasoningIndex: index },
  );
  assert.deepEqual(result.models[0]?.variants, []);
  assert.deepEqual(result.reasoning, []);
});
