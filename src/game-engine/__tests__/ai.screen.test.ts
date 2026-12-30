import test from "node:test";
import assert from "node:assert/strict";
import { createTestCard } from "./ai.test-utils";
import { selectScreenDeal, screenDeal } from "../sim/sim.screen";
import { DeckSnapshot } from "../sim/sim.types";

test("screening uses reproducible, disjoint seeds and alternates starting seats", () => {
  const deck: DeckSnapshot = {
    deck_id: "fixture",
    name: "fixture",
    source: "player",
    deck_effect: null,
    cards: Array.from({ length: 20 }, (_, i) =>
      createTestCard({ id: String(i), owner: "test" })
    ),
  };
  const table = {
    version: 1,
    fallback: { intercept: 0, perStat: 0, perMinSide: 0 },
    values: Object.fromEntries(deck.cards.map((_, i) => [String(i), i / 20])),
  };
  const before = structuredClone(deck);
  for (const pair of [0, 1]) {
    const best = selectScreenDeal(deck, 887, pair, table);
    assert.equal(best.p1Starts, pair === 0);
    assert.equal((best.seed - 887 * 100003) % 6, pair);
    assert.deepEqual(best, selectScreenDeal(deck, 887, pair, table));
    for (let i = 0; i < 24; i++) {
      const other = screenDeal(deck, 887 * 100003 + pair + 6 * i, table);
      if (other.p1Starts === best.p1Starts) assert.ok(best.gap <= other.gap);
    }
  }
  assert.deepEqual(deck, before);
});
