import test from "node:test";
import assert from "node:assert/strict";
import { TileStatus, TileTerrain } from "../../types/game.types";
import {
  comboPreference,
  guardianControl,
  preferCombo,
} from "../sim/sim.combos";
import {
  createTestCard,
  createTestGameState,
  placeCardOnBoard,
} from "./ai.test-utils";

const kaah = "kaahupahau_harbor_guardian",
  loki = "loki_flip";
function setup(...ids: string[]) {
  const hand = ids.map((abilityId, i) =>
    createTestCard({
      id: "h" + i,
      owner: "p1",
      abilityId,
      tags: abilityId === loki || abilityId === "fox" ? ["TRICKSTER"] : [],
    })
  );
  const state = createTestGameState({
    player1Hand: hand.map((c) => c.user_card_instance_id),
    hydrated: Object.fromEntries(hand.map((c) => [c.user_card_instance_id, c])),
  });
  function add(x: number, y: number, abilityId: string, owner = "p1") {
    const c = createTestCard({
      id: "b" + x + y,
      owner,
      abilityId,
      tags: abilityId === "fox" ? ["trickster"] : [],
    });
    placeCardOnBoard(state.board, { x, y }, c);
    return c;
  }
  const score = (i: number, x = 0, y = 0) =>
    comboPreference(state, "p1", { cardId: "h" + i, position: { x, y } });
  return { state, hand, add, score };
}

test("Kaah prefers a recapturable corner, a powered partner and Hachiman's row", () => {
  const { hand, add, score } = setup(kaah, "hachiman_warriors_aura");
  hand[1].current_power.top = 9;
  const corner = score(0);
  assert.ok(corner > score(0, 1, 1));
  hand[1].current_power.left = 9;
  assert.ok(score(0) > corner);
  const guard = add(1, 0, kaah);
  assert.ok(score(1, 2, 0) > score(1, 2, 1));
  assert.ok(score(0, 2, 0) > score(0, 2, 2));
  guard.current_power.top = 2;
  assert.equal(score(0, 2, 0), score(0, 2, 2));
});

test("Tyr and Hi'iaka help restore a depleted guardian", () => {
  const { add, score } = setup("tyr_binding_justice", "hiaka_cleansing_hula");
  const c = add(2, 2, kaah);
  const before = [score(0), score(1)];
  c.current_power.left = 1;
  assert.ok(score(0) > before[0] && score(1) > before[1]);
});

test("Loki counts controlled tricksters, rewards walls and saves the second copy", () => {
  const { add, score } = setup(loki, loki, "fox");
  assert.ok(score(0) < 0);
  assert.ok(score(2) > score(2, 1, 1));
  add(0, 1, "fox");
  add(1, 0, "fox", "p2");
  add(3, 2, "enemy", "p2");
  add(3, 3, "enemy", "p2");
  assert.equal(score(0), 0);
  add(2, 1, "fox");
  assert.ok(score(0) > 0);
});

test("Tsukuyomi develops early while Kanaloa is kept until closing turns", () => {
  const { add, score } = setup("tsukuyomi_moons_balance", "kanaloa_tide_ward");
  assert.ok(score(0) > 0 && score(1) < 0);
  for (let i = 4; i < 16; i++) add(i % 4, Math.floor(i / 4), "unit");
  assert.equal(score(0), 0);
  assert.equal(score(1), 0);
  assert.equal(preferCombo(1, -0.2), 1);
  assert.equal(preferCombo(-1, 0.2), -1);
});

test("terrain makers feed Pele, then Poliahu sets up Kupua", () => {
  const { state, score, add } = setup(
    "kamapuaa_wild_shift",
    "ragnarok_worlds_end",
    "pele_lava_field",
    "poliahu_icy_presence",
    "kupua_dual_aspect"
  );
  add(3, 3, "enemy", "p2");
  assert.ok(score(0) > 0 && score(1) > 0 && score(3) < 0);
  for (const terrain of [TileTerrain.Lava, TileTerrain.Ocean]) {
    for (let x = 0; x < 3; x++)
      state.board[1][x].tile_effect = {
        terrain,
        status: TileStatus.Normal,
        turns_left: 3,
      };
    if (terrain === TileTerrain.Lava) assert.ok(score(3) > 0 && score(4) < 0);
    else assert.ok(score(4) > 0);
  }
});

test("two ready guardians protect across the board, until one runs out of power", () => {
  const { state, add } = setup(kaah);
  add(0, 0, kaah);
  const other = add(3, 3, kaah);
  assert.equal(guardianControl(state, "p1"), 1);
  assert.equal(guardianControl(state, "p2"), -1);
  other.current_power.bottom = 2;
  assert.equal(guardianControl(state, "p1"), 0);
});

test("Tide Ward counter risk is independent of the hidden hand split", () => {
  const { state, score } = setup(kaah);
  const before = score(0);
  for (const id of [kaah, "kanaloa_tide_ward", "vanilla"]) {
    state.hydrated_card_data_cache![id] = createTestCard({
      id,
      owner: "p2",
      abilityId: id,
    });
  }
  state.player2.hand = [kaah, "kanaloa_tide_ward"];
  state.player2.deck = ["vanilla"];
  const exposed = score(0);
  assert.ok(exposed < before);
  state.player2.hand = [kaah, "vanilla"];
  state.player2.deck = ["kanaloa_tide_ward"];
  assert.equal(score(0), exposed);
});
