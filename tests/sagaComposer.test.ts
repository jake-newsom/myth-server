import test from "node:test";
import assert from "node:assert/strict";
import { reconcileMapConnections } from "../src/services/sagaMapGeneration.service";
import { resolveSagaMechanics } from "../src/game-engine/sagaBattle.configuration";
import { supportsSaga } from "../src/api/middlewares/sagaAccess";
const { read, validate, review } = require("../sagas/content");

for (const id of ["namazu_s1", "te_parata_s1"]) {
  test(
    id +
      " supports fixed layouts and rejects broken links, mechanics and grants",
    () => {
      const d = read(id);
      const map = validate(d);
      const pools = d.DECK_DEFINITIONS.filter((t: any) => t.floor === 1);
      const nodes = map.floors[0].rows
        .flatMap((r: any) => r.nodes)
        .map((n: any) => ({
          id: n.id,
          type: n.type,
          difficulty: n.battle_difficulty,
          next: n.next_node_ids,
          slot: pools.findIndex((t: any) => t.id === n.enemy_deck_id),
        }));
      d.THEME.templates = { 1: nodes };
      const authored = validate(d);
      assert.equal(authored.authored, true);
      assert.deepEqual(reconcileMapConnections(authored), authored);
      assert.deepEqual(validate(d).floors[0], authored.floors[0]);
      nodes[0].next = ["f2_r0_c0"];
      assert.throws(() => validate(d), /edge/);
      delete d.THEME.templates;
      d.shop[0].cost = -1;
      assert.throws(() => validate(d), /offer/);
      d.shop[0].cost = 400;
      d.SEASONAL_MECHANIC.floors[1].boss = [{ id: "absent" }];
      assert.throws(() => validate(d), /Unknown battle/);
    }
  );
  test(id + " revision is independent of random map rolls", () => {
    const d = read(id);
    const a = review(d);
    assert.equal(a.revision, review(d).revision);
    d.shop[1].cost++;
    assert.notEqual(a.revision, review(d).revision);
  });
}
test("saga build minimum rejects legacy and malformed headers", () => {
  assert(!supportsSaga("1.0.33"));
  assert(!supportsSaga("1.0.33", "1.0.32"));
  assert(!supportsSaga("1.0.33", "9.9.9-bad"));
  assert(supportsSaga("1.0.33", "1.0.33"));
  assert(supportsSaga(null));
});
test("saga sounds ship in the patch and reach the battle's mechanic config", () => {
  const { inventory } = require("../sagas/content");
  const d = read("namazu_s1");
  const audio = () =>
    inventory(d)
      .filter((f: any) => f.path.startsWith("audio/"))
      .map((f: any) => f.path + ":" + f.delivery);
  d.SEASONAL_MECHANIC.sfx = {
    fault_lines: { warning: "a.mp3", rupture: "b.mp3" },
  };
  d.BOSS_ABILITY.sound_effect = "b.mp3";
  d.SAGA_VARIANTS[0].sound_effect = "c.aac";
  assert.deepEqual(audio(), [
    "audio/sfx/a.mp3:patch",
    "audio/sfx/b.mp3:patch",
    "audio/sfx/c.aac:patch",
  ]);
  const configs = resolveSagaMechanics(
    d.SEASONAL_MECHANIC,
    { defeats_per_destroy: 3, pre_destroyed_tiles: 0 },
    { floor: 1, type: "battle" }
  );
  assert.deepEqual((configs[0] as any).sfx, {
    warning: "a.mp3",
    rupture: "b.mp3",
  });
  assert.equal(d.SEASONAL_MECHANIC.floors[1].battle[0].sfx, undefined);
  d.SAGA_VARIANTS[0].sound_effect = "../c.aac";
  assert.throws(() => validate(d), /sound file/);
});
