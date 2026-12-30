import assert from "node:assert/strict";
import { test } from "node:test";
import {
  definePlugin,
  type Diff,
  type EventMap,
  type FileVersions,
  type Json,
  type PanelView,
  type PluginManifest,
} from "@studio/plugin-api";

// Verificado por `npm run typecheck`: falha se algum dado da API deixar de ser JSON.
type AssertJson<T extends Json> = T;
export type Checks = [
  AssertJson<Diff>,
  AssertJson<FileVersions>,
  AssertJson<PanelView>,
  AssertJson<PluginManifest>,
  AssertJson<EventMap[keyof EventMap]>,
  // @ts-expect-error Date não é JSON
  AssertJson<{ when: Date }>,
];

test("definePlugin devolve o próprio plugin", () => {
  const plugin = { activate() {} };
  assert.equal(definePlugin(plugin), plugin);
});
