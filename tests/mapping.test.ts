import assert from "node:assert/strict";
import test from "node:test";
import { Model, Provider } from "@opencode/plugin";
import {
  PACKAGE_CHAT,
  PACKAGE_MESSAGES,
  PACKAGE_RESPONSES,
  buildInventory,
  parseModelsResponse,
  packageFor,
  protocolFor,
} from "../src/mapping.ts";

const providerID = Provider.ID.make("commandcode");
const modelID = (id: string) => Model.ID.make(id);

test("protocol priority prefers responses, then chat completions, then messages", () => {
  assert.equal(protocolFor(["/chat/completions", "/responses", "/messages"]), "responses");
  assert.equal(protocolFor(["/chat/completions", "/messages"]), "chat");
  assert.equal(protocolFor(["/messages"]), "messages");
  assert.equal(protocolFor(["/responses"]), "responses");
  assert.equal(protocolFor(["/chat/completions"]), "chat");
  assert.equal(protocolFor(["/unknown"]), undefined);
  assert.equal(protocolFor([]), undefined);
  assert.equal(protocolFor(undefined), undefined);
});

test("package mapping uses OpenCode native packages", () => {
  assert.equal(packageFor("responses"), PACKAGE_RESPONSES);
  assert.equal(packageFor("chat"), PACKAGE_CHAT);
  assert.equal(packageFor("messages"), PACKAGE_MESSAGES);
  assert.equal(PACKAGE_RESPONSES, "@opencode/ai/providers/openai-compatible/responses");
  assert.equal(PACKAGE_CHAT, "@opencode/ai/providers/openai-compatible");
  assert.equal(PACKAGE_MESSAGES, "@opencode/ai/providers/anthropic-compatible");
});

test("parseModelsResponse validates shape and normalizes entries", () => {
  assert.throws(() => parseModelsResponse(null), /expected an object/);
  assert.throws(() => parseModelsResponse({}), /missing data array/);

  const models = parseModelsResponse({
    object: "list",
    data: [
      {
        id: "gpt-6-luna",
        name: "GPT-6 Luna",
        context_length: 1050000,
        supported_endpoints: ["/chat/completions", "/responses"],
      },
      { id: "gpt-6-luna", name: "duplicate" },
      { id: "  ", name: "invalid" },
      { id: "chat-only", supported_endpoints: ["/chat/completions", 42] },
    ],
  });

  assert.equal(models.length, 2);
  assert.deepEqual(models[0], {
    id: "gpt-6-luna",
    name: "GPT-6 Luna",
    context_length: 1050000,
    supported_endpoints: ["/chat/completions", "/responses"],
  });
  assert.deepEqual(models[1], {
    id: "chat-only",
    supported_endpoints: ["/chat/completions"],
  });
});

test("buildInventory assigns one package per model and preserves known catalog metadata", () => {
  const known = Model.Info.default(providerID, modelID("deepseek/deepseek-v4.1-flash")) as any;
  known.name = "Catalog DeepSeek";
  known.limit = { context: 1_000_000, output: 128_000 };
  known.cost = [
    {
      input: 1,
      output: 2,
      cache: { read: 0.1, write: 0 },
    },
  ];
  known.capabilities.input = ["text"];

  const baseline = new Map<string, Model.Info>([["deepseek/deepseek-v4.1-flash", known]]);

  const result = buildInventory(
    providerID,
    [
      {
        id: "deepseek/deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        context_length: 1_000_000,
        supported_endpoints: ["/chat/completions", "/responses", "/messages"],
      },
      {
        id: "google/gemini-3.7-flash",
        name: "Gemini 3.7 Flash",
        context_length: 1_048_576,
        supported_endpoints: ["/chat/completions"],
      },
      {
        id: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
        context_length: 1_000_000,
        supported_endpoints: ["/messages"],
      },
      { id: "mystery-model", supported_endpoints: ["/other"] },
    ],
    baseline,
  );

  assert.equal(result.models.length, 3);
  assert.deepEqual(result.counts, { responses: 1, chat: 1, messages: 1, skipped: 1 });
  assert.deepEqual(result.skipped, ["mystery-model"]);

  const responses = result.models[0];
  assert.equal(responses.id, "deepseek/deepseek-v4.1-flash");
  assert.equal(responses.name, "DeepSeek V4.1 Flash");
  assert.equal(responses.package, PACKAGE_RESPONSES);
  assert.equal(responses.limit.context, 1_000_000);
  assert.equal(responses.limit.output, 128_000);
  assert.deepEqual(responses.cost, known.cost);
  assert.deepEqual(responses.capabilities.input, ["text"]);

  const chat = result.models[1];
  assert.equal(chat.package, PACKAGE_CHAT);
  assert.equal(chat.limit.context, 1_048_576);
  assert.equal(chat.limit.output, 32_000);

  const messages = result.models[2];
  assert.equal(messages.package, PACKAGE_MESSAGES);
});

test("buildInventory replaces catalog package with live endpoint decision", () => {
  const catalog = Model.Info.default(providerID, modelID("gpt-6-luna")) as any;
  catalog.package = PACKAGE_CHAT;
  const baseline = new Map<string, Model.Info>([["gpt-6-luna", catalog]]);

  const result = buildInventory(
    providerID,
    [{ id: "gpt-6-luna", name: "GPT-6 Luna", supported_endpoints: ["/chat/completions", "/responses"] }],
    baseline,
  );

  assert.equal(result.models[0]?.package, PACKAGE_RESPONSES);
  assert.equal(catalog.package, PACKAGE_CHAT, "baseline must not be mutated");
});
