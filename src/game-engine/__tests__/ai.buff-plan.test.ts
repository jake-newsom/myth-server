import assert from "node:assert/strict";
import test from "node:test";
import { EffectType } from "../../types/card.types";
import { buffPlan, preserveSetup } from "../sim/sim.buffPlan";
import {
  createTestCard,
  createTestGameState,
  placeCardOnBoard,
} from "./ai.test-utils";

const move = { cardId: "played", position: { x: 1, y: 1 } };
function example() {
  const played = createTestCard({ id: "played", owner: "p1" });
  const held = createTestCard({ id: "held", owner: "p1" });
  const enemy = createTestCard({ id: "enemy", owner: "p2" });
  const attacker = createTestCard({ id: "attacker", owner: "p2" });
  const other = createTestCard({ id: "other", owner: "p2" });
  const ally = createTestCard({ id: "ally", owner: "p1" });
  const s = createTestGameState({
    player1Hand: ["played", "held"],
    player2Hand: ["attacker"],
    hydrated: { played, held, enemy, attacker, other, ally },
  });
  s.player2.deck = ["other"];
  placeCardOnBoard(s.board, { x: 2, y: 1 }, enemy);
  placeCardOnBoard(s.board, { x: 0, y: 0 }, ally);
  return s;
}

test("a held buff counts when its edge breaks a tie and the simulated capture succeeds", () => {
  const s = example();
  const c = s.hydrated_card_data_cache!.played;
  c.temporary_effects.push({
    type: EffectType.Buff,
    duration: 9,
    power: { top: 1, right: 1, left: 1, bottom: 1 },
  });
  c.current_power.right = 5;
  const t = structuredClone(s);
  assert.equal(buffPlan(s, t, "p1", move), 0);
  t.board[1][2].card!.owner = "p1";
  assert.ok(buffPlan(s, t, "p1", move) > 0);
  c.current_power.right = 6;
  assert.equal(buffPlan(s, t, "p1", move), 0);
});

test("new hand power needs a playable follow-up", () => {
  const s = example(),
    t = structuredClone(s);
  t.hydrated_card_data_cache!.held.current_power.left = 5;
  assert.ok(buffPlan(s, t, "p1", move) > 0);
  t.board[1][3].tile_enabled = false;
  assert.equal(buffPlan(s, t, "p1", move), 0);
});

test("board reinforcement needs an open edge and ignores the hidden deal", () => {
  const s = example(),
    t = structuredClone(s);
  s.hydrated_card_data_cache!.attacker.current_power.left = 5;
  t.board[0][0].card!.current_power.right = 5;
  const value = buffPlan(s, t, "p1", move);
  assert.ok(value > 0);
  [s.player2.hand, s.player2.deck] = [s.player2.deck, s.player2.hand];
  assert.equal(buffPlan(s, t, "p1", move), value);
  t.board[0][1].tile_enabled = false;
  assert.equal(buffPlan(s, t, "p1", move), 0);
});

function opening(first: string, second: string) {
  const played = createTestCard({
    id: "played",
    owner: "p1",
    abilityId: first,
  });
  const held = createTestCard({ id: "held", owner: "p1", abilityId: second });
  return createTestGameState({
    player1Hand: ["played", "held"],
    hydrated: { played, held },
  });
}

test("a guardian and its support survive a joint mulligan", () => {
  const guard = "kaahupahau_harbor_guardian";
  const pair = opening(guard, "tyr_binding_justice");
  assert.deepEqual(preserveSetup(pair, "p1", ["played", "held"]), []);
  const single = opening(guard, "tawara_piercing_shot");
  assert.deepEqual(preserveSetup(single, "p1", ["played", "held"]), ["played"]);
  single.player1.deck = ["support"];
  single.hydrated_card_data_cache!.support =
    pair.hydrated_card_data_cache!.held;
  assert.deepEqual(preserveSetup(single, "p1", ["played"]), []);
});

test("one Tawara is kept and the duplicate can be exchanged", () => {
  const s = opening("tawara_piercing_shot", "tawara_piercing_shot");
  assert.deepEqual(preserveSetup(s, "p1", ["played", "held"]), ["held"]);
  assert.deepEqual(preserveSetup(s, "p1", ["played"]), ["played"]);
});
