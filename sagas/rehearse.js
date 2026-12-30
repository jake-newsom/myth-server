// Destructive integration fixture. Only accepts an explicitly named disposable loopback copy.
const assert = require("node:assert/strict");
const url = new URL(process.env.DATABASE_URL);
assert(
  ["localhost", "127.0.0.1"].includes(url.hostname) &&
    /^\/myth_sandbox_\d+$/.test(url.pathname)
);
process.env.NODE_ENV = "test";
process.env.SAGA_ROTATION_ENABLED = "false";
process.env.SAGA_FORCE_SEASON_ID = "";
require("ts-node/register/transpile-only");
const db = require("../src/config/db.config").default;
const { preview } = require("../src/services/sagaPreview.service");
const shop = require("../src/services/sagaShop.service").default;
const seasons = require("../src/models/sagaSeason.model").default;
async function test() {
  const q = async (s, p) => (await db.query(s, p)).rows;
  assert.equal(
    (await q("select current_database() d"))[0].d,
    url.pathname.slice(1)
  );
  const user = (
    await q(
      "select user_id from users where user_id<>'00000000-0000-0000-0000-000000000000' order by user_id limit 1"
    )
  )[0].user_id;
  const call = (a) => preview(user, "1.0.32", a);
  const flag = (
    await q(
      "select feature_flag_id from feature_flags where key='saga-preview'"
    )
  )[0].feature_flag_id;
  await q(
    "delete from user_feature_flags where user_id=$1 and feature_flag_id=$2",
    [user, flag]
  );
  await assert.rejects(call({}));
  await q(
    "insert into user_feature_flags(user_id,feature_flag_id,enabled) values($1,$2,true)",
    [user, flag]
  );
  const wallet = () =>
    q(
      "select echoes,pack_count,total_xp,(select count(*) from user_owned_cards where user_id=$1) cards from users where user_id=$1",
      [user]
    );
  const before = await wallet();
  for (const id of ["te_parata_s1", "namazu_s1"]) {
    assert.equal(await seasons.findById(id), null);
    await assert.rejects(shop.purchase(user, id, id + "_pack"));
    await assert.rejects(
      preview(user, "1.0.1", { action: "choose", season: id })
    );
    let v = await call({ action: "choose", season: id });
    const send = async (action, extra = {}) => {
      v = await call({
        action,
        session: v.session,
        step: v.state.step,
        ...extra,
      });
    };
    const stale = v.session;
    await send("restart");
    await assert.rejects(call({ session: stale, step: 0, action: "reset" }));
    for (let i = 0; i < 5; i++) await send("buy", { item: id + "_pack" });
    await assert.rejects(send("buy", { item: id + "_pack" }));
    await send("node", { node: v.state.available[0] });
    for (let i = 0; i < 20 && v.state.battle; i++) {
      const g = v.state.battle;
      const moves =
        require("../src/game-engine/sim/sim.searchAgent").legalMoves(
          g,
          "sim-p1"
        );
      const m = moves[0];
      await send("play", { ...m.position, card: m.cardId });
    }
    assert(!v.state.battle, "Preview battle did not resolve");
    for (let i = 0; i < 50 && v.state.available.length; i++) {
      if (v.state.battle) await send("win");
      else await send("node", { node: v.state.available[0] });
    }
    assert.equal(v.state.result, "Saga complete");
    await send("reset");
    assert(!v.state);
    console.log(id, "private route passed");
  }
  assert.deepEqual(await wallet(), before);
  process.env.SAGA_FORCE_SEASON_ID = "te_parata_s1";
  await q(
    "update saga_seasons set published=true where season_id='te_parata_s1'"
  );
  try {
    await q("update users set echoes=1500 where user_id=$1", [user]);
    await q(
      "delete from saga_player_seasons where player_id=$1 and season_id='te_parata_s1'",
      [user]
    );
    const buy = () => shop.purchase(user, "te_parata_s1", "te_parata_s1_pack");
    for (let i = 0; i < 4; i++) await buy();
    const results = await Promise.allSettled([buy(), buy()]);
    assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
    await assert.rejects(buy());
    assert.equal((await wallet())[0].echoes, 1375);
    await assert.rejects(
      shop.purchase(user, "te_parata_s1", "te_parata_s1_card_back")
    );
    assert.equal((await wallet())[0].echoes, 1375);
    await q(
      "update card_backs set is_active=true where code_key='te_parata_s1_card_back'"
    );
    await shop.purchase(user, "te_parata_s1", "te_parata_s1_card_back");
    assert.equal((await wallet())[0].echoes, 1275);
    console.log("transaction checks passed");
  } finally {
    await q(
      "update saga_seasons set published=false where season_id='te_parata_s1'"
    );
    await q(
      "update card_backs set is_active=false where code_key='te_parata_s1_card_back'"
    );
    await q(
      "delete from user_owned_card_backs where user_id=$1 and back_id in (select back_id from card_backs where code_key='te_parata_s1_card_back')",
      [user]
    );
  }
}
test()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.pool.end());
