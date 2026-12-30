const { assert } = require("./content");
const { isDeepStrictEqual: equal } = require("node:util");

// No seeding or rotation-pointer edits here. Only promote an existing tested snapshot.
async function publish(c, d, { revision, version, order, start, end }) {
  const id = d.SEASON_ID;
  assert(/^[1-9]\d{0,3}$/.test(order), "Explicit --order required");
  const from = new Date(start),
    until = new Date(end);
  assert(
    start?.endsWith("Z") &&
      end?.endsWith("Z") &&
      from < until &&
      until > new Date(),
    "Specify UTC --start and --end"
  );
  await c.query("SELECT pg_advisory_xact_lock(hashtext('saga-import'))");
  const s = (
    await c.query("SELECT * FROM saga_seasons WHERE season_id=$1 FOR UPDATE", [
      id,
    ])
  ).rows[0];
  assert(
    s &&
      !s.published &&
      s.revision === revision &&
      s.min_app_version === version,
    "Stage this exact revision privately before publishing"
  );
  assert(
    equal(s.theme, d.THEME) &&
      equal(s.seasonal_mechanic, {
        ...d.SEASONAL_MECHANIC,
        rewards: d.rewards,
      }) &&
      equal(
        s.shop_items.map(({ metadata, ...item }) => item),
        d.shop
      ),
    "Staged content differs from the definition"
  );
  assert(
    !(
      await c.query(
        "SELECT 1 FROM saga_seasons WHERE published AND rotation_order=$1",
        [order]
      )
    ).rowCount,
    "Rotation slot is occupied"
  );
  const decks = Object.values(s.enemy_decks).flat();
  const checked = await c.query(
    `SELECT d.deck_id FROM decks d JOIN deck_cards dc USING(deck_id)
    WHERE d.saga_only AND d.deck_id=ANY($1) GROUP BY d.deck_id HAVING count(*)=20`,
    [decks]
  );
  assert(
    checked.rowCount === d.DECK_DEFINITIONS.length,
    "Deck count or team size drift"
  );
  async function update(sql, params, count = 1) {
    const r = await c.query(sql, params);
    assert(
      r.rowCount === count,
      "Release target missing or ambiguous: " + sql.split(" ")[1]
    );
  }
  const paths = [d.BOSS_CARD, ...d.SAGA_VARIANTS].map((x) => x.image_url);
  await update(
    "UPDATE characters SET released_at=$2 WHERE name=$1 AND released_at>now() AND min_app_version=$3",
    [d.BOSS_CARD.character_name, from, version]
  );
  await update(
    "UPDATE card_variants SET released_at=$2 WHERE image_url=ANY($1) AND is_exclusive AND released_at>now() AND min_app_version=$3",
    [paths, from, version],
    paths.length
  );
  await update(
    "UPDATE card_backs SET is_active=true,min_app_version=$2 WHERE code_key=$1 AND NOT is_active",
    [d.CARD_BACK.code_key, version]
  );
  await update(
    "UPDATE card_borders SET is_active=true,min_app_version=$2 WHERE name=$1 AND image_url=$3 AND NOT is_active",
    [d.CARD_BORDER.name, version, d.CARD_BORDER.image_url]
  );
  for (const title of [d.CLEAR_TITLE, d.FIRST_ATTEMPT_TITLE].filter(Boolean))
    await update(
      "UPDATE titles SET is_active=true WHERE code_key=$1 AND NOT is_active",
      [title.code_key]
    );
  if (d.FLAWLESS_FRAME)
    await update(
      "UPDATE avatar_frames SET is_active=true WHERE code_key=$1 AND NOT is_active",
      [d.FLAWLESS_FRAME.code_key]
    );
  await update(
    "UPDATE saga_seasons SET published=true,rotation_order=$2,start_date=$3,end_date=$4,updated_at=now() WHERE season_id=$1",
    [id, order, from, until]
  );
  return { id, revision, order, from, until };
}
module.exports = { publish };
