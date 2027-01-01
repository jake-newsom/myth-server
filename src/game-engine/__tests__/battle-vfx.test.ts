import { TileStatus, TileTerrain } from "../../types/game.types";
import { battlePayload } from "../../sockets/battle-payload";
import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { TriggerMoment } from "../../types/card.types";
import { battleExtras, prepareBattleResponse } from "../battle-vfx";
import { triggerAbilities, resolveCombat } from "../game.utils";
import { pacePowerEvents, sumAnimationDelay } from "../game-events";
import {
  createEmptyBoard,
  createTestCard,
  createTestGameState,
  placeCardOnBoard,
} from "./ai.test-utils";

const keys = ["BATTLE_VFX_V1", "BATTLE_VFX_VIEWERS"];
const saved = keys.map((k) => process.env[k]);
beforeEach(() => {
  process.env.BATTLE_VFX_V1 = "true";
  process.env.BATTLE_VFX_VIEWERS = "p1,p2";
});
afterEach(() =>
  keys.forEach((key, i) => {
    const value = saved[i];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  })
);

function scenario(abilityId?: string) {
  const board = createEmptyBoard(5);
  const position = { x: 1, y: 1 };
  const source = createTestCard({ id: "caster", owner: "p1", abilityId });
  placeCardOnBoard(board, position, source);
  const enemy = createTestCard({ id: "enemy", owner: "p2" });
  placeCardOnBoard(board, { x: 2, y: 1 }, enemy);
  const state = createTestGameState({ board });
  const run = () =>
    triggerAbilities(TriggerMoment.OnPlace, {
      state,
      position,
      triggerCard: source,
      triggerMoment: TriggerMoment.OnPlace,
    });
  return { state, run, source, enemy, position };
}

test("two Thor casts keep ordered contacts through legacy merges without changing events or timers", () => {
  const { state, run } = scenario("thor_push");
  placeCardOnBoard(
    state.board,
    { x: 3, y: 3 },
    createTestCard({ id: "other", owner: "p2" })
  );
  const raw = [...run(), ...run()];
  const expected = pacePowerEvents(structuredClone(raw));
  const events = prepareBattleResponse(raw);
  assert.deepEqual(events, expected);
  assert.equal(events.length, 2);
  assert.equal(sumAnimationDelay(events), sumAnimationDelay(expected));
  const casts = battleExtras(events, state, "p1", true).vfxV1!.casts;
  assert.deepEqual(
    casts.map((c) => c.castId),
    ["1", "2"]
  );
  for (const cast of casts) {
    assert.equal(cast.source.instanceId, "caster");
    assert.deepEqual(
      cast.contacts.map((c) => c.hitIndex),
      [0, 1]
    );
    assert.deepEqual(
      cast.contacts.map((c) => c.eventId),
      events.map((e) => e.eventId)
    );
  }
  assert.deepEqual(battleExtras(events, state, "p1", false), {});
  assert.deepEqual(battleExtras(events, state, "stranger", true), {});
  assert.deepEqual(
    battleExtras(structuredClone(events), state, "p1", true),
    {}
  );
  delete process.env.BATTLE_VFX_VIEWERS;
  assert.deepEqual(battleExtras(events, state, "p1", true), {});
  process.env.BATTLE_VFX_VIEWERS = "*";
  delete process.env.BATTLE_VFX_V1;
  assert.deepEqual(battleExtras(events, state, "p1", true), {});
});

test("Tide Ward hand source stays private even when both seats opt in", () => {
  const { state, run } = scenario();
  const ward = createTestCard({
    id: "hidden",
    owner: "p1",
    abilityId: "kanaloa_tide_ward",
  });
  ward.base_card_data.special_ability!.triggerMoments = [
    TriggerMoment.HandOnPlace,
  ];
  state.player1.hand.push("hidden");
  state.hydrated_card_data_cache!["hidden"] = ward;
  const events = prepareBattleResponse(run());
  const cast = battleExtras(events, state, "p1", true).vfxV1!.casts[0];
  assert.deepEqual(cast.source, { zone: "hand", instanceId: "hidden" });
  assert.equal(cast.triggerOrigin?.instanceId, "caster");
  assert.deepEqual(cast.contacts[0].target, cast.triggerOrigin);
  assert.deepEqual(battleExtras(events, state, "p2", true), {});
  assert.ok(!JSON.stringify(events).includes("hidden"));
});

test("push identifies the mover separately from its source, skips stale anchors", () => {
  const { state, run } = scenario("laamaomao_gale_aura");
  const events = prepareBattleResponse(run());
  const cast = battleExtras(events, state, "p2", true).vfxV1!.casts[0];
  assert.equal(cast.source.instanceId, "caster");
  const hit = cast.contacts[0];
  assert.ok(hit.target.zone === "board");
  assert.deepEqual(hit.originalTarget?.cell, hit.from);
  assert.equal(hit.target.instanceId, "enemy");
  assert.deepEqual(hit.from, { x: 2, y: 1 });
  assert.deepEqual(hit.to, { x: 3, y: 1 });
  state.board[1][3].card = null;
  assert.deepEqual(battleExtras(events, state, "p2", true), {});
});

test("Harbor Guardian protects the victim without replacing the attacker or flipping ownership", () => {
  const { state, source, position, enemy } = scenario();
  source.current_power.right = 9;
  placeCardOnBoard(
    state.board,
    { x: 3, y: 1 },
    createTestCard({
      id: "guard",
      owner: "p2",
      abilityId: "kaahupahau_harbor_guardian",
    })
  );
  const events = prepareBattleResponse(
    resolveCombat(state, position, "p1").events
  );
  const cast = battleExtras(events, state, "p1", true).vfxV1!.casts[0];
  assert.equal(cast.source.instanceId, "guard");
  assert.equal(cast.triggerOrigin?.instanceId, "caster");
  assert.ok(cast.contacts[0].target.zone === "board");
  assert.deepEqual(cast.contacts[0].originalTarget, cast.contacts[0].target);
  assert.equal(cast.contacts[0].target.instanceId, "enemy");
  assert.equal(enemy.owner, "p2");
});

test("disabled and enabled Gale Aura have identical rules and wire outcomes", () => {
  function collect(enabled: string) {
    process.env.BATTLE_VFX_V1 = enabled;
    const { state, run } = scenario("laamaomao_gale_aura");
    const events = prepareBattleResponse(run());
    assert.equal(
      !!battleExtras(events, state, "p1", true).vfxV1,
      enabled === "true"
    );
    return {
      state,
      events: events.map(({ eventId, timestamp, ...rest }) => rest),
    };
  }
  assert.deepEqual(collect("false"), collect("true"));
});

test("Earthshaker separates the requested cell from resolved fault geometry", () => {
  for (const requested of [{ x: 1, y: 2 }, undefined]) {
    const { state, position, source } = scenario("namazu_earthshaker");
    state.board[1][2].card = null;
    source.base_card_data.special_ability!.triggerMoments = [
      TriggerMoment.AfterCombat,
    ];
    const events = prepareBattleResponse(
      resolveCombat(state, position, "p1", requested).events
    );
    const cast = battleExtras(events, state, "p1", true).vfxV1!.casts[0];
    assert.deepEqual(cast.requestedCell, requested);
    assert.equal(cast.contacts[0].target.zone, "faults");
    assert.equal(
      events.find((e) => e.eventId === cast.contacts[0].eventId)?.type,
      "BOARD_FAULTS_CHANGED"
    );
  }
});

test("socket projection gates each connection and suppresses the opponent's choice packet", () => {
  const { state, run } = scenario("gashadokuro_bone_chill");
  state.player2.hand.push("private");
  const events = prepareBattleResponse(run());
  const modern = { user_id: "p1", vfxV1: true };
  const legacy = battlePayload(state, { events }, { user_id: "p1" })!;
  const upgraded = battlePayload(state, { events }, modern)!;
  assert.deepEqual(Object.keys(legacy), ["gameState", "events"]);
  assert.deepEqual(legacy.gameState.player2.hand, [null]);
  assert.equal(upgraded.vfxV1?.casts[0].abilityId, "gashadokuro_bone_chill");
  const { vfxV1, ...rest } = upgraded;
  assert.deepEqual(rest, legacy);
  assert.equal(
    battlePayload(state, { events }, { user_id: "p2", vfxV1: true }, "p1"),
    undefined
  );
  assert.deepEqual(battlePayload(state, { events }, modern, "p1"), upgraded);
});

test("a public scene identifies its board caster without identifying a hidden hand source", () => {
  const { run, state } = scenario("bragi_inspire");
  const tiles = run().filter(e => e.type === "TILE_STATE_CHANGED");
  assert.ok(tiles.length > 0);
  assert.ok(tiles.every(e => e.vfxSourceId === "caster"));

  const hidden = createTestCard({ id: "hidden", owner: "p1", abilityId: "maui_sun_trick" });
  hidden.base_card_data.special_ability!.triggerMoments = [TriggerMoment.HandOnRoundEnd];
  state.player1.hand.push("hidden");
  state.hydrated_card_data_cache!["hidden"] = hidden;
  const end = triggerAbilities(TriggerMoment.OnRoundEnd, {
    state, position: { x: 0, y: 0 }, triggerMoment: TriggerMoment.OnRoundEnd,
  });
  assert.ok(end.length > 0);
  assert.ok(end.every(e => !e.vfxSourceId));
});

test("Bone Chill reserves one scene wait across all adjacent enemies", () => {
  const { state, run } = scenario("gashadokuro_bone_chill");
  placeCardOnBoard(state.board, { x: 1, y: 2 }, createTestCard({ id: "second", owner: "p2" }));
  const events = prepareBattleResponse(run());
  assert.deepEqual(events.map(e => e.vfxSourceId), ["caster", "caster"]);
  assert.deepEqual(events.map(e => e.vfxSceneMs), [1330, undefined]);
  assert.equal(sumAnimationDelay(events) - sumAnimationDelay(events.map(e => ({ ...e, vfxSceneMs: undefined }))), 1330);
});

for (const [id,label,wait] of [
  ["heimdall_block","heimdall_gate",1320],
  ["jorogumo_web_curse","web-curse",1790],
] as const) {
  test(id + " sends one timed cast for just the three empty tiles", () => {
    const { run } = scenario(id);
    const events = prepareBattleResponse(run());
    assert.equal(events.length,3);
    assert.ok(events.every(e => e.vfxSourceId === "caster" && "tile" in e &&
      (e as {tile?: {tile_effect?: {animation_label?: string}}}).tile?.tile_effect?.animation_label === label));
    assert.deepEqual(events.map(e => e.vfxSceneMs),[wait,undefined,undefined]);
  });
}

test("Sacred Spring identifies the board caster and the hand recipient", () => {
  const { state, source, position } = scenario("mooinanea_sacred_spring");
  source.base_card_data.special_ability!.triggerMoments = [TriggerMoment.OnRoundEnd];
  state.board[position.y][position.x].tile_effect = {
    status: TileStatus.Normal, terrain: TileTerrain.Ocean, turns_left: 3,
  };
  const target = createTestCard({ id: "recipient", owner: "p1" });
  state.player1.hand = ["recipient"];
  state.hydrated_card_data_cache!["recipient"] = target;
  const events = triggerAbilities(TriggerMoment.OnRoundEnd, {
    state, position, triggerMoment: TriggerMoment.OnRoundEnd,
  });
  assert.ok(events.some(e => e.type === "CARD_POWER_CHANGED" && e.vfxSourceId === "caster"
    && "cardId" in e && e.cardId === "recipient"));
});

test("Njord and Poliʻahu identify one cast across the whole row and all power changes", () => {
  for (const [id, ms] of [["njord_sea", 2400], ["poliahu_icy_presence", 2390]] as const) {
    const { state, run, enemy } = scenario(id);
    enemy.base_card_data.tags = ["sea"];
    for (const tile of state.board[1]) {
      tile.tile_effect = { status: TileStatus.Cursed, terrain: TileTerrain.Lava, turns_left: 1 };
    }
    const events = prepareBattleResponse(run());
    assert.equal(events.filter(e => e.type === "TILE_STATE_CHANGED").length, 5);
    assert.ok(events.some(e => e.type === "CARD_POWER_CHANGED"));
    assert.ok(events.every(e => e.vfxSourceId === "caster"));
    assert.deepEqual(events.filter(e => e.vfxSceneMs).map(e => e.vfxSceneMs), [ms]);
  }
});

test("Kamohoaliʻi's defense buff carries the board source and SEA hand target", () => {
  const { state, source, position, enemy } = scenario("kamohoalii_oceans_shield");
  source.base_card_data.special_ability!.triggerMoments = [TriggerMoment.OnDefend];
  state.player1.hand = ["sea"];
  state.hydrated_card_data_cache!["sea"] = createTestCard({ id: "sea", owner: "p1", tags: ["sea"] });
  const events = triggerAbilities(TriggerMoment.OnDefend, {
    state, position, triggerCard: source, flippedBy: enemy, triggerMoment: TriggerMoment.OnDefend,
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].vfxSourceId, "caster");
  assert.ok("cardId" in events[0] && events[0].cardId === "sea");
});
