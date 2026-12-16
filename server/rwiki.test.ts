import test from "node:test";
import assert from "node:assert/strict";
import { buildRwikiConfigYaml, getDefaultSettings } from "./rwiki";

test("buildRwikiConfigYaml writes max_tokens: -1 for paseo/agent mode when maxTokens is 0", () => {
  const paseoSettings = {
    ...getDefaultSettings(),
    executorMode: "paseo" as const,
    paseoProvider: "antigravity" as const,
    maxTokens: 0,
    maxRequests: 0,
  };
  const paseoYaml = buildRwikiConfigYaml(paseoSettings);
  assert.match(paseoYaml, /^budget:\n  max_tokens: -1$/m);

  const agentSettings = {
    ...getDefaultSettings(),
    executorMode: "agent" as const,
    agentPreset: "agy" as const,
    maxTokens: 0,
    maxRequests: 0,
  };
  const agentYaml = buildRwikiConfigYaml(agentSettings);
  assert.match(agentYaml, /^budget:\n  max_tokens: -1$/m);
});

test("buildRwikiConfigYaml preserves explicit maxTokens and leaves Direct API default untouched", () => {
  const explicitAgent = {
    ...getDefaultSettings(),
    executorMode: "agent" as const,
    agentPreset: "agy" as const,
    maxTokens: 5_000_000,
    maxRequests: 100,
  };
  const explicitYaml = buildRwikiConfigYaml(explicitAgent);
  assert.match(explicitYaml, /max_requests: 100/);
  assert.match(explicitYaml, /max_tokens: 5000000/);

  const apiDefault = {
    ...getDefaultSettings(),
    executorMode: "api" as const,
    baseUrl: "https://api.example.com/v1",
    model: "test-model",
    maxTokens: 0,
    maxRequests: 0,
  };
  const apiYaml = buildRwikiConfigYaml(apiDefault);
  assert.doesNotMatch(apiYaml, /^budget:/m);
  assert.doesNotMatch(apiYaml, /max_tokens:/);
});
