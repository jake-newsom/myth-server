import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveSagaMechanics } from "../sagaBattle.configuration";

const legacy = { defeats_per_destroy: 2, pre_destroyed_tiles: 0 };

describe("resolveSagaMechanics per-floor overrides", () => {
  const seasonal = {
    mechanics: [{ id: "maelstrom", quadrant_count: 4 }],
    floors: {
      1: { battle: [{ id: "maelstrom", quadrant_count: 1 }], boss: [{ id: "maelstrom", quadrant_count: 2 }] },
    },
  };

  it("uses the floor/node-type entry when present", () => {
    assert.deepEqual(resolveSagaMechanics(seasonal, legacy, { floor: 1, type: "battle" }),
      [{ id: "maelstrom", quadrant_count: 1 }]);
    assert.deepEqual(resolveSagaMechanics(seasonal, legacy, { floor: 1, type: "boss" }),
      [{ id: "maelstrom", quadrant_count: 2 }]);
  });

  it("falls back to season-wide mechanics for floors without an entry", () => {
    assert.deepEqual(resolveSagaMechanics(seasonal, legacy, { floor: 3, type: "boss" }),
      [{ id: "maelstrom", quadrant_count: 4 }]);
  });

  it("keeps Ragnarok legacy behavior", () => {
    assert.deepEqual(resolveSagaMechanics({ id: "worlds_end" }, legacy, { floor: 3, type: "boss" }),
      [{ id: "worlds_end", ...legacy }]);
  });

  it("validates override entries", () => {
    assert.throws(() => resolveSagaMechanics(
      { floors: { 1: { battle: [{ id: "maelstrom", quadrant_count: 9 }] } } }, legacy, { floor: 1, type: "battle" }));
  });
});
