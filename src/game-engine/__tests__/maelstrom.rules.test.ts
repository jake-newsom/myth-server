import test from "node:test";
import assert from "node:assert/strict";
import { GameLogic } from "../game.logic";
import { simulationContext } from "../simulation.context";
import { movesFromRotation, rotateQuadrants } from "../battleMechanic.tiles";
import { initializeBattleMechanics, validateBattleMechanics } from "../battleMechanics";
import { TileStatus, TileTerrain } from "../../types/game.types";
import { TriggerMoment } from "../../types/card.types";
import { EVENT_TYPES } from "../../types/game-engine.types";
import { sumAnimationDelay } from "../game-events";
import {
  createEmptyBoard,
  createTestCard,
  createTestGameState,
  placeCardOnBoard,
} from "./ai.test-utils";

/**
 * Maelstrom (Te Parata saga): at round end, chosen 2x2 quadrants rotate CCW,
 * carrying cards and tiles. No combat is resolved.
 */

function inSimulation(fn: () => void | Promise<void>) {
  return async () => {
    simulationContext.enterSimulation();
    try {
      await fn();
    } finally {
      simulationContext.exitSimulation();
    }
  };
}

function cardAt(state: ReturnType<typeof createTestGameState>, x: number, y: number) {
  return state.board[y][x].card?.user_card_instance_id ?? null;
}

test("rotates a quadrant counter-clockwise: [A B / C D] -> [B D / A C]", () => {
  const state = createTestGameState({ board: createEmptyBoard() });
  placeCardOnBoard(state.board, { x: 0, y: 0 }, createTestCard({ id: "A", owner: "p1" }));
  placeCardOnBoard(state.board, { x: 1, y: 0 }, createTestCard({ id: "B", owner: "p2" }));
  placeCardOnBoard(state.board, { x: 0, y: 1 }, createTestCard({ id: "C", owner: "p1" }));
  placeCardOnBoard(state.board, { x: 1, y: 1 }, createTestCard({ id: "D", owner: "p2" }));

  const { events } = rotateQuadrants(state, [0]);
  const moveEvents = movesFromRotation(events[0] as any);

  assert.equal(cardAt(state, 0, 0), "B");
  assert.equal(cardAt(state, 1, 0), "D");
  assert.equal(cardAt(state, 0, 1), "A");
  assert.equal(cardAt(state, 1, 1), "C");
  assert.equal(events.length, 1);
  assert.equal(events[0].type, EVENT_TYPES.BOARD_QUADRANT_ROTATED);
  assert.equal(moveEvents.length, 4);
  // Owners never change.
  assert.equal(state.board[0][0].card?.owner, "p2");
});

test("tiles rotate with the cards: terrain, wards and destroyed tiles", () => {
  const state = createTestGameState({ board: createEmptyBoard() });
  // Quadrant 3 (BR): TL=(2,2) ocean, TR=(3,2) ward, BR=(3,3) destroyed.
  state.board[2][2].tile_effect = { status: TileStatus.Normal, terrain: TileTerrain.Ocean, turns_left: 9999 };
  state.board[2][3].tile_effect = { status: TileStatus.Blocked, turns_left: 2, animation_label: "heimdall_gate" };
  state.board[3][3].tile_enabled = false;
  state.board[3][3].tile_effect = { status: TileStatus.Blocked, turns_left: 9999, animation_label: "worlds_end" };

  rotateQuadrants(state, [3]);

  // TL -> BL, TR -> TL, BR -> TR
  assert.equal(state.board[3][2].tile_effect?.terrain, TileTerrain.Ocean);
  assert.equal(state.board[2][2].tile_effect?.animation_label, "heimdall_gate");
  assert.equal(state.board[2][3].tile_enabled, false);
  assert.equal(state.board[2][3].tile_effect?.animation_label, "worlds_end");
  // Other quadrants untouched.
  assert.equal(state.board[0][0].tile_effect, undefined);
});

test("non-4x4 boards are left alone", () => {
  const state = createTestGameState({ board: createEmptyBoard(5) });
  placeCardOnBoard(state.board, { x: 0, y: 0 }, createTestCard({ id: "A", owner: "p1" }));
  const { events } = rotateQuadrants(state, [0]);
  assert.equal(events.length, 0);
  assert.equal(cardAt(state, 0, 0), "A");
});

test("config validation", () => {
  assert.doesNotThrow(() => validateBattleMechanics([{ id: "maelstrom", quadrant_count: 2 }]));
  assert.doesNotThrow(() => validateBattleMechanics([{ id: "maelstrom", quadrants: [0, 3] }]));
  assert.throws(() => validateBattleMechanics([{ id: "maelstrom", quadrant_count: 5 }]));
  assert.throws(() => validateBattleMechanics([{ id: "maelstrom", quadrants: [4] }]));
  assert.throws(() => validateBattleMechanics([{ id: "maelstrom" }]));
});

test(
  "quadrant_count picks a set at battle start",
  inSimulation(() => {
    const state = createTestGameState({ board: createEmptyBoard() });
    initializeBattleMechanics(state, [{ id: "maelstrom", quadrant_count: 2 }]);
    const q = state.mechanics![0].quadrants!;
    assert.equal(q.length, 2);
    assert.equal(new Set(q).size, 2);
    assert.ok(q.every((n) => n >= 0 && n <= 3));
  }),
);

test(
  "quadrant_count re-rolls after every rotation; the rolled set is what rotates next",
  inSimulation(async () => {
    let state = createTestGameState({ board: createEmptyBoard(), turnNumber: 1 });
    initializeBattleMechanics(state, [{ id: "maelstrom", quadrant_count: 1 }]);
    const seen = new Set<number>();
    for (let round = 0; round < 12; round++) {
      const upcoming = [...state.mechanics![0].quadrants!];
      assert.equal(upcoming.length, 1);
      seen.add(upcoming[0]);
      const a = await GameLogic.endTurn(state, "p1");
      const b = await GameLogic.endTurn(a.state, "p2");
      const rotated = b.events.find((e) => e.type === EVENT_TYPES.BOARD_QUADRANT_ROTATED) as
        | { quadrants: number[] }
        | undefined;
      assert.deepEqual(rotated?.quadrants, upcoming);
      state = b.state;
    }
    assert.ok(seen.size > 1, "expected the quadrant to change across 12 rounds");
  }),
);

test(
  "explicit quadrants stay fixed every round",
  inSimulation(async () => {
    let state = createTestGameState({ board: createEmptyBoard(), turnNumber: 1 });
    initializeBattleMechanics(state, [{ id: "maelstrom", quadrants: [2] }]);
    for (let round = 0; round < 3; round++) {
      const a = await GameLogic.endTurn(state, "p1");
      const b = await GameLogic.endTurn(a.state, "p2");
      assert.deepEqual(b.state.mechanics![0].quadrants, [2]);
      state = b.state;
    }
  }),
);

test(
  "rotates only at round end, with no flips",
  inSimulation(async () => {
    const state = createTestGameState({ board: createEmptyBoard(), turnNumber: 1 });
    initializeBattleMechanics(state, [{ id: "maelstrom", quadrants: [0] }]);
    // A strong p1 card next to a weak p2 card: rotation must not trigger combat.
    placeCardOnBoard(state.board, { x: 0, y: 0 }, createTestCard({ id: "strong", owner: "p1", power: { top: 9, right: 9, bottom: 9, left: 9 } }));
    placeCardOnBoard(state.board, { x: 2, y: 1 }, createTestCard({ id: "weak", owner: "p2", power: { top: 1, right: 1, bottom: 1, left: 1 } }));

    // Turn 1 ends: not a round end.
    const t1 = await GameLogic.endTurn(state, "p1");
    assert.equal(cardAt(t1.state, 0, 0), "strong");
    assert.ok(!t1.events.some((e) => e.type === EVENT_TYPES.BOARD_QUADRANT_ROTATED));

    // Turn 2 ends: round end -> quadrant 0 rotates; strong moves (0,0)->(0,1)... then to (1,1) next round.
    const t2 = await GameLogic.endTurn(t1.state, "p2");
    assert.equal(cardAt(t2.state, 0, 1), "strong");
    assert.ok(t2.events.some((e) => e.type === EVENT_TYPES.BOARD_QUADRANT_ROTATED));
    // Synthetic moves are not sent to the client.
    assert.ok(!t2.events.some((e) => e.type === EVENT_TYPES.CARD_MOVED));

    const t3 = await GameLogic.endTurn(t2.state, "p1");
    const t4 = await GameLogic.endTurn(t3.state, "p2");
    // strong now at (1,1), adjacent to weak at (2,1) — but no combat.
    assert.equal(cardAt(t4.state, 1, 1), "strong");
    assert.equal(t4.state.board[1][2].card?.owner, "p2");
    assert.ok(!t4.events.some((e) => e.type === EVENT_TYPES.CARD_FLIPPED));
  }),
);

function undertowState() {
  const boss = createTestCard({ id: "boss", owner: "p1", abilityId: "te_parata_undertow" });
  boss.base_card_data.special_ability!.triggerMoments = [TriggerMoment.OnPlace];
  const state = createTestGameState({ player1Hand: ["boss"], hydrated: { boss } });
  placeCardOnBoard(state.board, { x: 0, y: 0 }, createTestCard({ id: "enemy", owner: "p2" }));
  return state;
}

test("Undertow pulls a distant enemy into combat, weakening only the chosen enemy", inSimulation(async () => {
  const state = undertowState();
  placeCardOnBoard(state.board, { x: 2, y: 3 }, createTestCard({ id: "ally", owner: "p1" }));
  const result = await GameLogic.placeCard(state, "p1", "boss", { x: 3, y: 3 },
    { x: 0, y: 0, swapWith: { x: 2, y: 3 } });
  assert.equal(cardAt(result.state, 0, 0), "ally");
  assert.equal(cardAt(result.state, 2, 3), "enemy");
  assert.deepEqual(result.state.board[3][2].card!.current_power, { top: 2, right: 2, bottom: 2, left: 2 });
  assert.equal(result.state.board[0][0].card!.current_power.top, 4);
  assert.equal(result.state.board[3][2].card!.owner, "p1");
  assert.equal(result.events.filter(e => e.type === EVENT_TYPES.CARD_MOVED).length, 1);
  assert.equal(result.events.filter(e => e.type === EVENT_TYPES.CARD_FLIPPED).length, 1);
  // The client plays the whole swap before it goes on, so the turn timer has to wait for it.
  const others = result.events.filter(e => e.type !== EVENT_TYPES.CARD_MOVED);
  assert.ok(sumAnimationDelay(result.events) - sumAnimationDelay(others) >= 2130);
}));

test("Undertow cannot swap an enemy with itself", inSimulation(async () => {
  const result = await GameLogic.placeCard(undertowState(), "p1", "boss", { x: 1, y: 0 });
  assert.equal(cardAt(result.state, 0, 0), "enemy");
  assert.equal(result.state.board[0][0].card!.current_power.top, 4);
}));

test("Undertow rejects a partner beside only the enemy", inSimulation(async () => {
  const state = undertowState();
  placeCardOnBoard(state.board, { x: 0, y: 1 }, createTestCard({ id: "other", owner: "p2" }));
  await assert.rejects(GameLogic.placeCard(state, "p1", "boss", { x: 2, y: 0 },
    { x: 0, y: 0, swapWith: { x: 0, y: 1 } }), /Invalid ability target/);
}));

test("Untargeted Undertow skips swaps when Te Parata has no occupied neighbours", inSimulation(async () => {
  const state = undertowState();
  placeCardOnBoard(state.board, { x: 0, y: 1 }, createTestCard({ id: "other", owner: "p2" }));
  const result = await GameLogic.placeCard(state, "p1", "boss", { x: 3, y: 3 });
  assert.equal(cardAt(result.state, 0, 0), "enemy");
  assert.equal(cardAt(result.state, 0, 1), "other");
  assert.ok(!result.events.some(e => e.type === EVENT_TYPES.CARD_MOVED));
  assert.ok(!result.events.some(e => e.type === EVENT_TYPES.CARD_FLIPPED));
}));
