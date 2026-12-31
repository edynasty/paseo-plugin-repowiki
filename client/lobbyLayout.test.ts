import assert from "node:assert/strict";
import test from "node:test";
import { chunkLobbyRows, getLobbyGridColumns } from "./lobbyLayout";

test("getLobbyGridColumns chooses responsive breakpoints cleanly", () => {
  assert.equal(getLobbyGridColumns(1200, true), 1);
  assert.equal(getLobbyGridColumns(0, false), 3);
  assert.equal(getLobbyGridColumns(520, false), 1);
  assert.equal(getLobbyGridColumns(640, false), 2);
  assert.equal(getLobbyGridColumns(939, false), 2);
  assert.equal(getLobbyGridColumns(940, false), 3);
  assert.equal(getLobbyGridColumns(1088, false), 3);
});

test("chunkLobbyRows preserves order and creates trailing partial rows", () => {
  const rows = chunkLobbyRows([1, 2, 3, 4, 5], 3);
  assert.deepEqual(rows, [
    [1, 2, 3],
    [4, 5],
  ]);
  assert.deepEqual(chunkLobbyRows([], 3), []);
  assert.deepEqual(chunkLobbyRows(["a", "b"], 0), [["a"], ["b"]]);
});
