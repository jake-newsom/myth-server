import { isSilenced } from "../ability.utils";
import test from "node:test";
import assert from "node:assert/strict";
import { TriggerMoment } from "../../types/card.types";
import { sanitizeGameStateForPlayer } from "../../utils/sanitize";
import {
  createTestCard,
  createTestGameState,
  placeCardOnBoard,
} from "./ai.test-utils";
import { cloneSimulationState } from "../sim/sim.clone";
import {
  distinctPlacements,
  targetedMoves,
  effectPriority,
  shortlist,
} from "../sim/sim.tactics";
import { sampleWorld } from "../sim/sim.adaptiveSearch";
import { simulationContext } from "../simulation.context";
import { GameLogic } from "../game.logic";
import { createAgent } from "../sim/sim.agents";
import { legalMoves } from "../sim/sim.searchAgent";

const power = (n: number) => ({ top: n, right: n, bottom: n, left: n });
const move = { cardId: "a", position: { x: 1, y: 1 } };

function fixture(abilityId = "tawara_piercing_shot") {
  const a = createTestCard({
    id: "a",
    owner: "p1",
    abilityId,
    power: power(5),
  });
  const b = createTestCard({ id: "b", owner: "p2", power: power(1) });
  const c = createTestCard({ id: "c", owner: "p2", power: power(5) });
  const d = createTestCard({ id: "d", owner: "p2" });
  const e = createTestCard({ id: "e", owner: "p2" });
  const s = createTestGameState({
    player1Hand: ["a"],
    player2Hand: ["d", "e"],
    hydrated: { a, b, c, d, e },
  });
  placeCardOnBoard(s.board, { x: 3, y: 0 }, b);
  placeCardOnBoard(s.board, { x: 3, y: 3 }, c);
  return s;
}

test("Tawara uses strict power threshold, excluding tile landing bonuses and allies", async () => {
  const s = fixture();
  assert.deepEqual(targetedMoves(s, [move]), [
    { ...move, targetPosition: { x: 3, y: 0 } },
  ]);
  const chosen = await simulationContext.withSimulation(
    () => createAgent("v8.6:targets").chooseMove(s, "p1"),
    15
  );
  assert.deepEqual(chosen?.targetPosition, { x: 3, y: 0 });
  const next = await simulationContext.withSimulation(() =>
    GameLogic.placeCard(s, "p1", "a", move.position, chosen?.targetPosition)
  );
  assert.equal(next.state.board[0][3].card?.owner, "p1");
  s.board[0][3].card!.owner = "p1";
  assert.deepEqual(targetedMoves(s, [move]), [move]);
});

test("Urashima can target either enemy regardless of power", () => {
  const s = fixture("urashima_time_shift");
  assert.deepEqual(
    targetedMoves(s, [move]).map((m) => m.targetPosition),
    [
      { x: 3, y: 0 },
      { x: 3, y: 3 },
    ]
  );
});

test("Namazu has two corner targets and four interior directions that can be played", async () => {
  const s = fixture("namazu_earthshaker");
  s.hydrated_card_data_cache!.a.base_card_data.special_ability!.triggerMoments =
    [TriggerMoment.AfterCombat];
  assert.equal(
    targetedMoves(s, [{ ...move, position: { x: 0, y: 0 } }]).length,
    2
  );
  const options = targetedMoves(s, [move]);
  assert.equal(options.length, 4);
  const lines = new Set<string>();
  for (const m of options) {
    const { state } = await simulationContext.withSimulation(() =>
      GameLogic.placeCard(s, "p1", "a", m.position, m.targetPosition)
    );
    lines.add(
      JSON.stringify(state.faults?.map(({ x, y, dir }) => [x, y, dir]))
    );
  }
  assert.equal(lines.size, 4);
});

test("Frigg's reveal stays internal and forgets cards as they leave the hand", async () => {
  const s = fixture("frigg_bless");
  await simulationContext.withSimulation(async () => {
    const { state } = await GameLogic.placeCard(s, "p1", "a", move.position);
    assert.deepEqual(state.player2.revealed_hand_ids, ["d", "e"]);
    for (const seat of ["p1", "p2"])
      assert.equal(
        sanitizeGameStateForPlayer(state, seat).player2.revealed_hand_ids,
        undefined
      );
    const ids = await createAgent("v8.6:targets").chooseHandTargets(
      state,
      "p1"
    );
    assert.equal(ids.length, 1);
    const next = (await GameLogic.resolveHandChoice(state, ids)).state;
    const discarded = (await GameLogic.discardCard(next, "p2", 0)).state;
    assert.deepEqual(discarded.player2.revealed_hand_ids, ["e"]);
    const played = (await GameLogic.placeCard(next, "p2", "d", { x: 0, y: 0 }))
      .state;
    assert.deepEqual(played.player2.revealed_hand_ids, ["e"]);
  }, 1);
});

test("a revealed card is fixed while unknown slots are resampled", async () => {
  const s = fixture();
  s.player2.revealed_hand_ids = ["e", "stale"];
  s.player2.deck = ["new", "other"];
  const seen = new Set<string>();
  for (let seed = 0; seed < 20; seed++) {
    const w = await simulationContext.withSimulation(
      async () => sampleWorld(s, "p1"),
      seed
    );
    assert.equal(w.player2.hand.length, 2);
    assert.ok(w.player2.hand.includes("e"));
    assert.ok(!w.player2.deck.includes("e"));
    seen.add(w.player2.hand[1]);
  }
  assert.equal(seen.size, 3);
});

test("duplicate reduction respects card state and information shown to the opponent", () => {
  const s = fixture();
  const cache = s.hydrated_card_data_cache!;
  cache.copy = { ...cache.a, user_card_instance_id: "copy" };
  s.player1.hand.push("copy");
  const moves = legalMoves(s, "p1");
  assert.equal(distinctPlacements(s, "p1", moves).length, moves.length / 2);
  s.player1.revealed_hand_ids = ["copy"];
  assert.equal(distinctPlacements(s, "p1", moves).length, moves.length);
  s.player1.revealed_hand_ids = [];
  cache.copy.current_power = power(6);
  assert.equal(distinctPlacements(s, "p1", moves).length, moves.length);
});

test("simulation copies preserve aliases, isolate mutations and handle cycles", () => {
  const s = fixture();
  const card = s.hydrated_card_data_cache!.b;
  Object.assign(card, { loop: card });
  const copy = cloneSimulationState(s);
  assert.deepEqual(copy, s);
  assert.equal(copy.board[0][3].card, copy.hydrated_card_data_cache!.b);
  copy.board[0][3].card!.current_power.top = 9;
  assert.equal(card.current_power.top, 1);
});

test("high-impact candidates and different cards survive pruning", () => {
  const s = fixture();
  const next = cloneSimulationState(s);
  next.board[0][3].card!.owner = "p1";
  const strong = { move, next, v: -0.5 };
  const other = { move: { ...move, cardId: "other" }, next: s, v: 0.7 };
  assert.ok(effectPriority(s, next, "p1") > effectPriority(s, s, "p1"));
  assert.deepEqual(shortlist(s, "p1", [other, strong], 1, false, true), [
    other,
    strong,
  ]);
  assert.deepEqual(shortlist(s, "p1", [other, strong], 1, true, false), [
    other,
    strong,
  ]);
});

import { prepareSearchState } from "../ai.prepare";
import { chooseAIMulligan } from "../game.mulligan";

test("private search preparation batches missing cards by owner and leaves stored hands alone", async (t) => {
  const state = fixture();
  state.player1.deck = ["x", "y"];
  state.player2.deck = ["z"];
  const before = structuredClone(state);
  const hydrate = t.mock.method(
    GameLogic,
    "hydrateCardInstances",
    async (ids: string[], owner: string) =>
      new Map(ids.map((id) => [id, createTestCard({ id, owner })]))
  );
  const prepared = await prepareSearchState(state);
  assert.equal(hydrate.mock.callCount(), 2);
  assert.equal(prepared.hydrated_card_data_cache!.z.owner, "p2");
  assert.equal(prepared.hydrated_card_data_cache!.x.owner, "p1");
  assert.deepEqual(state, before);
  await prepareSearchState(prepared);
  assert.equal(hydrate.mock.callCount(), 2);
  await simulationContext.withSimulation(() => GameLogic.drawCard(state, "p1"));
  assert.equal(hydrate.mock.callCount(), 2);
});

test("hybrid mulligan can only veto rule picks and does not read draw order", async () => {
  const state = fixture();
  const cache = state.hydrated_card_data_cache!;
  for (let i = 1; i < 10; i++) {
    const id = "hand" + i;
    cache[id] = createTestCard({ id, owner: "p1", power: power(i) });
    (i < 5 ? state.player1.hand : state.player1.deck).push(id);
  }
  const rule = chooseAIMulligan(state, "p1");
  const pick = () =>
    simulationContext.withSimulation(
      () => createAgent("v8.6:hybrid").chooseMulligan(state, "p1"),
      17
    );
  const chosen = await pick();
  assert.ok(chosen.every((id) => rule.includes(id)));
  state.player1.deck.reverse();
  assert.deepEqual(await pick(), chosen);
});

import { avoid } from "../sim/sim.adaptiveSearch";
test("reply weights match drawing two of four without replacement", () => {
  assert.equal(avoid(4, 0, 2), 1);
  assert.equal(avoid(4, 1, 2), 0.5);
  assert.equal(avoid(4, 2, 2), 1 / 6);
  assert.equal(avoid(4, 3, 2), 0);
  assert.equal(avoid(0, 0, 0), 1);
});

function walledCorner(ability: string) {
  const state = fixture(ability);
  for (const position of [{ x: 2, y: 0 }, { x: 3, y: 1 }]) {
    const id = "wall-" + position.x;
    const card = createTestCard({ id, owner: "p2", power: power(7) });
    state.hydrated_card_data_cache![id] = card;
    placeCardOnBoard(state.board, position, card);
  }
  return state;
}

test("Tawara can defeat a walled-in target from across the board", async () => {
  const state = walledCorner("tawara_piercing_shot");
  const target = { x: 3, y: 0 };
  const result = await simulationContext.withSimulation(() =>
    GameLogic.placeCard(state, "p1", "a", { x: 0, y: 3 }, target)
  );
  assert.equal(result.state.board[0][3].card?.owner, "p1");
});

test("a second active guardian protects a walled-in guardian from Tawara", async () => {
  const state = walledCorner("tawara_piercing_shot");
  for (const x of [2, 3]) {
    const id = "guardian-" + x;
    const card = createTestCard({
      id, owner: "p2", power: power(4), abilityId: "kaahupahau_harbor_guardian",
    });
    state.hydrated_card_data_cache![id] = card;
    placeCardOnBoard(state.board, { x, y: 0 }, card);
  }
  const result = await simulationContext.withSimulation(() =>
    GameLogic.placeCard(state, "p1", "a", { x: 0, y: 3 }, { x: 3, y: 0 })
  );
  assert.equal(result.state.board[0][3].card?.owner, "p2");
  assert.equal(result.state.board[0][2].card?.current_power.top, 1);
});

test("Urashima can silence a stronger walled-in enemy without capturing it", async () => {
  const state = walledCorner("urashima_time_shift");
  const card = createTestCard({
    id: "tyr", owner: "p2", power: power(9), abilityId: "tyr_binding_justice",
  });
  state.hydrated_card_data_cache!.tyr = card;
  placeCardOnBoard(state.board, { x: 3, y: 0 }, card);
  const result = await simulationContext.withSimulation(() =>
    GameLogic.placeCard(state, "p1", "a", { x: 0, y: 3 }, { x: 3, y: 0 })
  );
  const target = result.state.board[0][3].card!;
  assert.equal(target.owner, "p2");
  assert.ok(isSilenced(target));
});

for (const ability of ["urashima_time_shift", "tawara_piercing_shot"]) {
  test(ability + " targets the enclosed enemy while attacking the exposed one", async () => {
    const s = walledCorner(ability);
    for (const x of [2, 3]) {
      const id = "defender-" + x;
      const card = createTestCard({
        id, owner: "p2", power: power(x === 3 ? 3 : 4),
        abilityId: ability === "urashima_time_shift" ? "kaahupahau_harbor_guardian" : undefined,
      });
      s.hydrated_card_data_cache![id] = card;
      placeCardOnBoard(s.board, { x, y: 0 }, card);
    }
    await simulationContext.withSimulation(async () => {
      const pick = await createAgent("v8.6:disruption").chooseMove(s, "p1");
      assert.deepEqual(pick?.targetPosition, { x: 3, y: 0 });
      const { state } = await GameLogic.placeCard(s, "p1", "a", pick!.position, pick!.targetPosition);
      assert.equal(state.board[0][2].card?.owner, "p1");
    }, 15);
  });
}

test("Frigg weakens the winning reply even when it has lower total power", async () => {
  const s = fixture("frigg_bless");
  const cache = s.hydrated_card_data_cache!;
  cache.d = createTestCard({ id: "d", owner: "p2", power: { ...power(1), left: 7 } });
  cache.e = createTestCard({ id: "e", owner: "p2", power: { ...power(9), left: 1, top: 1 } });
  s.player2.hand = ["e", "d"];
  // Leave the bottom-right corner and the square to its left for Frigg.
  let n = 0;
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    if (y === 3 && x >= 2) {
      s.board[y][x].card = null;
      continue;
    }
    const id = "tile-" + n;
    const card = createTestCard({ id, owner: n++ < 7 ? "p1" : "p2", power: power(9) });
    cache[id] = card;
    placeCardOnBoard(s.board, { x, y }, card);
  }
  await simulationContext.withSimulation(async () => {
    const { state } = await GameLogic.placeCard(s, "p1", "a", { x: 2, y: 3 });
    assert.deepEqual(await createAgent("v8.6:disruption").chooseHandTargets(state, "p1"), ["d"]);
  }, 17);
});
