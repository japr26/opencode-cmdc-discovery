import assert from "node:assert/strict";
import test from "node:test";
import { Model, Provider } from "@opencode/plugin";
import { buildCapabilityIndex, lookupCapabilities } from "../src/capabilities.ts";
import { buildInventory } from "../src/mapping.ts";

test("buildCapabilityIndex extracts modalities and skips commandcode", () => {
  const index = buildCapabilityIndex({
    commandcode: {
      models: {
        "deepseek/deepseek-v4-flash": { modalities: { input: ["text"], output: ["text"] } },
      },
    },
    deepseek: {
      models: {
        "deepseek-v4-flash": {
          attachment: true,
          tool_call: true,
          modalities: { input: ["text", "image"], output: ["text"] },
          canonical_model_id: "deepseek/deepseek-v4.1-flash-1214",
        },
      },
    },
  });

  const found = lookupCapabilities(index, "deepseek/deepseek-v4-flash");
  assert.deepEqual(found, {
    inputs: ["text", "image"],
    outputs: ["text"],
    tools: true,
    source: "models.dev:deepseek",
  });
});

test("lookupCapabilities prefers canonical owners and trusted providers", () => {
  const index = buildCapabilityIndex({
    "some-gateway": {
      models: {
        "deepseek/deepseek-v4-flash": { modalities: { input: ["text"], output: ["text"] } },
      },
    },
    deepseek: {
      models: {
        "deepseek-v4-flash": {
          modalities: { input: ["text", "image"], output: ["text"] },
          canonical_model_id: "deepseek/deepseek-v4.1-flash-1214",
        },
      },
    },
    openai: {
      models: {
        "deepseek-v4-flash": { modalities: { input: ["text"], output: ["text"] } },
      },
    },
  });

  const found = lookupCapabilities(index, "deepseek/deepseek-v4-flash");
  assert.equal(found?.source, "models.dev:deepseek");
  assert.deepEqual(found?.inputs, ["text", "image"]);
});

test("buildInventory enriches baseline capabilities with trusted image input", () => {
  const providerID = Provider.ID.make("commandcode");
  const known = Model.Info.default(providerID, Model.ID.make("deepseek/deepseek-v4-flash")) as any;
  known.capabilities.input = ["text"];
  const baseline = new Map<string, Model.Info>([["deepseek/deepseek-v4-flash", known]]);

  const index = buildCapabilityIndex({
    deepseek: {
      models: {
        "deepseek-v4-flash": {
          modalities: { input: ["text", "image"], output: ["text"] },
          canonical_model_id: "deepseek/deepseek-v4.1-flash-1214",
        },
      },
    },
  });

  const result = buildInventory(
    providerID,
    [
      {
        id: "deepseek/deepseek-v4-flash",
        name: "DeepSeek V4 Flash",
        supported_endpoints: ["/responses"],
      },
    ],
    baseline,
    { inferReasoning: false, inferCapabilities: true, capabilityIndex: index },
  );

  assert.deepEqual(result.models[0]?.capabilities.input, ["text", "image"]);
  assert.deepEqual(result.capabilities, [
    { modelId: "deepseek/deepseek-v4-flash", source: "models.dev:deepseek", inputs: ["text", "image"] },
  ]);
  assert.deepEqual(baseline.get("deepseek/deepseek-v4-flash")?.capabilities.input, ["text"]);
});

test("buildInventory can disable capability enrichment", () => {
  const providerID = Provider.ID.make("commandcode");
  const known = Model.Info.default(providerID, Model.ID.make("deepseek/deepseek-v4-flash")) as any;
  known.capabilities.input = ["text"];
  const baseline = new Map<string, Model.Info>([["deepseek/deepseek-v4-flash", known]]);
  const index = buildCapabilityIndex({
    deepseek: {
      models: {
        "deepseek-v4-flash": { modalities: { input: ["text", "image"], output: ["text"] } },
      },
    },
  });

  const result = buildInventory(
    providerID,
    [{ id: "deepseek/deepseek-v4-flash", supported_endpoints: ["/responses"] }],
    baseline,
    { inferReasoning: false, inferCapabilities: false, capabilityIndex: index },
  );

  assert.deepEqual(result.models[0]?.capabilities.input, ["text"]);
  assert.deepEqual(result.capabilities, []);
});
