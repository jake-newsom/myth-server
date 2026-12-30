import test from "node:test";
import assert from "node:assert/strict";
import { GameLogic } from "../game.logic";
import * as gameUtils from "../game.utils";
import { simulationContext } from "../simulation.context";
import { withSimulationSeed } from "../simulation.rng";
import { initializeBattleMechanics, validateBattleMechanics } from "../battleMechanics";
import {
  boardLineEdges,
  closeExpiredFaults,
  edgeKey,
  isEdgeFaulted,
  openFaults,
  pickEarthshakerSide,
  pickTelegraphEdges,
} from "../battleMechanic.faults";
import { TriggerMoment } from "../../types/card.types";
import { EVENT_TYPES } from "../../types/game-engine.types";
import {
  createEmptyBoard,
  createTestCard,
  createTestGameState,
  placeCardOnBoard,
} from "./ai.test-utils";

/**
 * FAULTS (Namazu saga, docs/SAGA-NAMAZU.md): no standard combat across a
 * faulted edge; abilities ignore faults; faults belong to the board edge.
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

const p = (n: number) => ({ top: n, right: n, bottom: n, left: n });

test("a fault blocks a capture; other sides still resolve", () => {
  const state = createTestGameState({ board: createEmptyBoard(), turnNumber: 1 });
  placeCardOnBoard(state.board, { x: 0, y: 1 }, createTestCard({ id: "west", owner: "p2", power: p(1) }));
  placeCardOnBoard(state.board, { x: 2, y: 1 }, createTestCard({ id: "east", owner: "p2", power: p(1) }));
  placeCardOnBoard(state.board, { x: 1, y: 1 }, createTestCard({ id: "big", owner: "p1", power: p(9) }));
  // Crack between (1,1) and (2,1).
  openFaults(state, [{ x: 1, y: 1, dir: "right" }], "mechanic");

  const { events } = gameUtils.resolveCombat(state, { x: 1, y: 1 }, "p1");

  assert.equal(state.board[1][0].card?.owner, "p1", "west flips normally");
  assert.equal(state.board[1][2].card?.owner, "p2", "east is behind the fault");
  const blocked = events.filter((e) => e.type === EVENT_TYPES.COMBAT_BLOCKED_BY_FAULT) as any[];
  assert.equal(blocked.length, 1);
  assert.deepEqual(blocked[0].defender, { x: 2, y: 1 });
  assert.equal(blocked[0].side, "right");
});

test("a fault that cancels a losing attack emits no feedback", () => {
  const state = createTestGameState({ board: createEmptyBoard(), turnNumber: 1 });
  placeCardOnBoard(state.board, { x: 2, y: 1 }, createTestCard({ id: "east", owner: "p2", power: p(9) }));
  placeCardOnBoard(state.board, { x: 1, y: 1 }, createTestCard({ id: "small", owner: "p1", power: p(1) }));
  openFaults(state, [{ x: 1, y: 1, dir: "right" }], "mechanic");
  const { events } = gameUtils.resolveCombat(state, { x: 1, y: 1 }, "p1");
  assert.ok(!events.some((e) => e.type === EVENT_TYPES.COMBAT_BLOCKED_BY_FAULT));
  assert.ok(!events.some((e) => e.type === EVENT_TYPES.CARD_DEFENDED));
});

test("edges are canonical: both sides of a crack see it", () => {
  const state = createTestGameState({ board: createEmptyBoard() });
  openFaults(state, [{ x: 2, y: 0, dir: "down" }], "mechanic");
  assert.ok(isEdgeFaulted(state, { x: 2, y: 0 }, "bottom"));
  assert.ok(isEdgeFaulted(state, { x: 2, y: 1 }, "top"));
  assert.ok(!isEdgeFaulted(state, { x: 2, y: 1 }, "bottom"));
  assert.ok(!isEdgeFaulted(state, { x: 0, y: 0 }, "top"), "border side is never faulted");
});

test("card faults expire on time, and a refresh only extends", () => {
  const state = createTestGameState({ board: createEmptyBoard(), turnNumber: 4 });
  openFaults(state, [{ x: 0, y: 0, dir: "right" }], "card");
  assert.equal(state.faults![0].expires_turn, 7);

  // Re-opening earlier-expiring must not shorten.
  state.turn_number = 2;
  assert.equal(openFaults(state, [{ x: 0, y: 0, dir: "right" }], "card").length, 0);
  assert.equal(state.faults![0].expires_turn, 7);

  state.turn_number = 6;
  assert.equal(closeExpiredFaults(state).length, 0);
  state.turn_number = 7;
  const closed = closeExpiredFaults(state);
  assert.equal(closed[0].type, EVENT_TYPES.BOARD_FAULTS_CHANGED);
  assert.equal(state.faults!.length, 0);
});

test("mechanic faults are permanent; a mechanic rupture makes a card fault permanent", () => {
  const state = createTestGameState({ board: createEmptyBoard(), turnNumber: 4 });
  openFaults(state, [{ x: 0, y: 0, dir: "right" }], "card", "namazu");
  openFaults(state, [{ x: 1, y: 1, dir: "down" }], "mechanic");
  // Mechanic rupture on the timed card fault upgrades it.
  assert.equal(openFaults(state, [{ x: 0, y: 0, dir: "right" }], "mechanic").length, 1);
  assert.ok(state.faults!.every((f) => f.source === "mechanic"));
  // ...and a later Earthshaker never downgrades it back to timed.
  assert.equal(openFaults(state, [{ x: 0, y: 0, dir: "right" }], "card", "namazu").length, 0);
  state.turn_number = 99;
  assert.equal(closeExpiredFaults(state).length, 0);
  assert.equal(state.faults!.length, 2);
});

test("telegraph never seals a tile, even with many picks", async () => {
  for (let seed = 1; seed <= 40; seed++) {
    await withSimulationSeed(seed, async () => {
      const state = createTestGameState({ board: createEmptyBoard() });
      openFaults(state, pickTelegraphEdges(state, 24), "mechanic");
      const keys = new Set(state.faults!.map(edgeKey));
      for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 4; x++) {
          const sides = (["top", "right", "bottom", "left"] as const).filter(
            (side) => !(side === "top" && y === 0) && !(side === "left" && x === 0) &&
              !(side === "bottom" && y === 3) && !(side === "right" && x === 3)
          );
          assert.ok(
            sides.some((side) => !isEdgeFaulted(state, { x, y }, side)),
            `seed ${seed}: tile (${x},${y}) sealed; faults=${[...keys].join(" ")}`
          );
        }
      }
    });
  }
});

test("telegraph picks are deterministic under a seed", async () => {
  const pick = () =>
    withSimulationSeed(1234, async () => {
      const state = createTestGameState({ board: createEmptyBoard() });
      placeCardOnBoard(state.board, { x: 1, y: 1 }, createTestCard({ id: "a", owner: "p1" }));
      return pickTelegraphEdges(state, 3);
    });
  assert.deepEqual(await pick(), await pick());
});

test("config validation", () => {
  assert.doesNotThrow(() => validateBattleMechanics([{ id: "fault_lines", faults_per_round: 2, persist: 1 }]));
  assert.throws(() => validateBattleMechanics([{ id: "fault_lines", faults_per_round: 0 }]));
  assert.throws(() => validateBattleMechanics([{ id: "fault_lines" } as any]));
});

test(
  "fault_lines: telegraph at start, rupture at round end, stay open for the rest of the battle",
  inSimulation(async () => {
    let state = createTestGameState({ board: createEmptyBoard(), turnNumber: 1 });
    const startEvents = initializeBattleMechanics(state, [{ id: "fault_lines", faults_per_round: 2 }]);
    const telegraphed = [...state.mechanics![0].telegraphed!];
    assert.equal(telegraphed.length, 2);
    assert.equal(startEvents[0].type, EVENT_TYPES.BOARD_FAULTS_CHANGED);
    assert.equal(state.faults, undefined);

    // Turn 1 ends: not a round end.
    state = (await GameLogic.endTurn(state, "p1")).state;
    assert.equal(state.faults?.length ?? 0, 0);

    // Turn 2 ends: telegraphed seams rupture; new ones are telegraphed.
    const r1 = await GameLogic.endTurn(state, "p2");
    state = r1.state;
    assert.deepEqual(
      state.faults!.map(edgeKey).sort(),
      telegraphed.map(edgeKey).sort()
    );
    assert.equal(state.mechanics![0].telegraphed!.length, 2);
    assert.ok(r1.events.some((e) => e.type === EVENT_TYPES.BOARD_FAULTS_CHANGED));

    // Round 2 (turns 3-4): the first faults stay open all round...
    state = (await GameLogic.endTurn(state, "p1")).state;
    assert.ok(telegraphed.every((edge) => state.faults!.some((f) => edgeKey(f) === edgeKey(edge))));
    // ...and stay open when round 2's seams rupture: both sets are now open.
    const round2Telegraph = [...state.mechanics![0].telegraphed!];
    state = (await GameLogic.endTurn(state, "p2")).state;
    const expected = [...new Set([...telegraphed, ...round2Telegraph].map(edgeKey))].sort();
    assert.deepEqual(state.faults!.map(edgeKey).sort(), expected);
  }),
);

test(
  "fault_lines: faults accumulate and never close (legacy `persist` ignored)",
  inSimulation(async () => {
    let state = createTestGameState({ board: createEmptyBoard(), turnNumber: 1 });
    initializeBattleMechanics(state, [{ id: "fault_lines", faults_per_round: 1, persist: 1 }]);
    const first = edgeKey(state.mechanics![0].telegraphed![0]);
    let prev = 0;
    for (let t = 0; t < 12; t++) {
      const r = await GameLogic.endTurn(state, t % 2 ? "p2" : "p1");
      state = r.state;
      const count = state.faults?.length ?? 0;
      assert.ok(count >= prev, "the open set never shrinks");
      prev = count;
      assert.ok(
        !r.events.some((e) => e.type === EVENT_TYPES.BOARD_FAULTS_CHANGED && ((e as any).closed?.length ?? 0) > 0),
        "no mechanic fault ever closes"
      );
    }
    assert.ok(state.faults!.some((f) => edgeKey(f) === first));
  }),
);

test("faults stay put when the card next to them moves", () => {
  const state = createTestGameState({ board: createEmptyBoard() });
  openFaults(state, [{ x: 0, y: 0, dir: "right" }], "card", "namazu");
  state.board[0][0].card = null;
  assert.ok(isEdgeFaulted(state, { x: 0, y: 0 }, "right"));
});

// --- Namazu: namazu_earthshaker (AfterCombat) ---

function namazu(owner: string) {
  const card = createTestCard({
    id: "namazu",
    owner,
    abilityId: "namazu_earthshaker",
    power: { top: 11, right: 12, bottom: 4, left: 9 },
  });
  card.base_card_data.special_ability!.triggerMoments = [TriggerMoment.AfterCombat];
  return card;
}

test(
  "Namazu: chosen side cracks the whole board line and blocks a far pair",
  inSimulation(() => {
    const state = createTestGameState({ board: createEmptyBoard(), turnNumber: 5 });
    placeCardOnBoard(state.board, { x: 1, y: 1 }, namazu("p1"));
    // Tap the tile BELOW Namazu -> line between rows 1 and 2.
    const { events } = gameUtils.resolveCombat(state, { x: 1, y: 1 }, "p1", { x: 1, y: 2 });

    assert.deepEqual(
      state.faults!.map(edgeKey).sort(),
      ["0,1,down", "1,1,down", "2,1,down", "3,1,down"]
    );
    assert.ok(state.faults!.every((f) => f.expires_turn === 8 && f.source === "card"));
    assert.ok(events.some((e) => e.type === EVENT_TYPES.BOARD_FAULTS_CHANGED));

    // A pair far from Namazu, across the same line, can't fight.
    placeCardOnBoard(state.board, { x: 3, y: 2 }, createTestCard({ id: "weak", owner: "p1", power: p(1) }));
    placeCardOnBoard(state.board, { x: 3, y: 1 }, createTestCard({ id: "strong", owner: "p2", power: p(9) }));
    gameUtils.resolveCombat(state, { x: 3, y: 1 }, "p2");
    assert.equal(state.board[2][3].card?.owner, "p1");
  }),
);

test(
  "Namazu fault closes at the end of the owner's next turn (3 turns)",
  inSimulation(async () => {
    let state = createTestGameState({ board: createEmptyBoard(), turnNumber: 5 });
    placeCardOnBoard(state.board, { x: 1, y: 1 }, namazu("p1"));
    gameUtils.resolveCombat(state, { x: 1, y: 1 }, "p1", { x: 2, y: 1 });
    state = (await GameLogic.endTurn(state, "p1")).state; // end T (5)
    assert.equal(state.faults!.length, 4);
    state = (await GameLogic.endTurn(state, "p2")).state; // end T+1
    assert.equal(state.faults!.length, 4);
    state = (await GameLogic.endTurn(state, "p1")).state; // end T+2
    assert.equal(state.faults!.length, 0);
  }),
);

test(
  "Namazu rejects a non-adjacent or off-board target",
  inSimulation(() => {
    const state = createTestGameState({ board: createEmptyBoard(), turnNumber: 1 });
    placeCardOnBoard(state.board, { x: 0, y: 0 }, namazu("p1"));
    assert.throws(() => gameUtils.resolveCombat(state, { x: 0, y: 0 }, "p1", { x: 2, y: 0 }), /Invalid ability target/);
    assert.throws(() => gameUtils.resolveCombat(state, { x: 0, y: 0 }, "p1", { x: -1, y: 0 }), /Invalid ability target/);
  }),
);

test(
  "Namazu extends an existing fault, never shortens it",
  inSimulation(() => {
    const state = createTestGameState({ board: createEmptyBoard(), turnNumber: 3 });
    state.faults = [{ x: 2, y: 1, dir: "down", opened_turn: 1, expires_turn: 4, source: "mechanic" }];
    placeCardOnBoard(state.board, { x: 1, y: 1 }, namazu("p1"));
    gameUtils.resolveCombat(state, { x: 1, y: 1 }, "p1", { x: 1, y: 2 });
    assert.equal(state.faults.length, 4);
    // The permanent mechanic fault stays permanent; the new card ones are timed.
    const mech = state.faults.find((f) => f.x === 2 && f.y === 1);
    assert.equal(mech?.source, "mechanic");
    assert.ok(state.faults.filter((f) => f !== mech).every((f) => f.expires_turn === 6 && f.source === "card"));
  }),
);

test(
  "Namazu default line: blocks the enemy threat; empty board -> weakest side",
  inSimulation(() => {
    const empty = createTestGameState({ board: createEmptyBoard() });
    placeCardOnBoard(empty.board, { x: 1, y: 1 }, namazu("p2"));
    assert.equal(pickEarthshakerSide(empty, { x: 1, y: 1 }, "p2"), "bottom");
    // No target (AI / timeout): the ability uses the same default.
    gameUtils.resolveCombat(empty, { x: 1, y: 1 }, "p2");
    assert.deepEqual(empty.faults!.map(edgeKey).sort(), boardLineEdges(empty, { x: 1, y: 1 }, "bottom").map(edgeKey).sort());

    // An enemy 9 at (3,0) threatens our 2 at (3,1) across the row-0/row-1 line.
    const state = createTestGameState({ board: createEmptyBoard() });
    placeCardOnBoard(state.board, { x: 1, y: 1 }, namazu("p2"));
    placeCardOnBoard(state.board, { x: 3, y: 1 }, createTestCard({ id: "ours", owner: "p2", power: p(2) }));
    placeCardOnBoard(state.board, { x: 3, y: 0 }, createTestCard({ id: "theirs", owner: "p1", power: p(9) }));
    // top line: +1 (blocks 9 -> 2) +0.5 (empty above Namazu) = 1.5;
    // bottom line: +0.5 +0.5 (empties below our two cards) = 1.0.
    assert.equal(pickEarthshakerSide(state, { x: 1, y: 1 }, "p2"), "top");
  }),
);

test(
  "Namazu on a 3x3 board cracks 3 edges; corner has 2 choices",
  inSimulation(() => {
    const state = createTestGameState({ board: createEmptyBoard(3), turnNumber: 1 });
    placeCardOnBoard(state.board, { x: 0, y: 0 }, namazu("p1"));
    gameUtils.resolveCombat(state, { x: 0, y: 0 }, "p1", { x: 1, y: 0 });
    assert.deepEqual(state.faults!.map(edgeKey).sort(), ["0,0,right", "0,1,right", "0,2,right"]);
  }),
);

test(
  "abilities ignore faults (a fault blocks attacks, not magic)",
  inSimulation(() => {
    const state = createTestGameState({ board: createEmptyBoard(), turnNumber: 1 });
    // Fully crack around (1,1); an AfterCombat Namazu still opens its line.
    openFaults(state, boardLineEdges(state, { x: 1, y: 1 }, "top"), "mechanic");
    placeCardOnBoard(state.board, { x: 1, y: 1 }, namazu("p1"));
    gameUtils.resolveCombat(state, { x: 1, y: 1 }, "p1", { x: 0, y: 1 });
    assert.ok(isEdgeFaulted(state, { x: 1, y: 1 }, "left"));
  }),
);
