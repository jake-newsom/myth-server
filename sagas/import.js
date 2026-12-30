const { assert, validate } = require("./content");
const AI_PLAYER_ID = "00000000-0000-0000-0000-000000000000";
async function stage(client, d, { version, revision, phase }) {
  const {
    SEASON_ID,
    SEASON_NAME,
    SET_NAME,
    CARD_BACK,
    CARD_BORDER,
    BOSS_CARD,
    BOSS_ABILITY,
    SAGA_VARIANTS,
    LEGENDARY_ANCHORS,
    FIRST_ATTEMPT_TITLE,
    CLEAR_TITLE,
    FLAWLESS_FRAME,
    THEME,
    SEASONAL_MECHANIC,
    DECK_DEFINITIONS,
  } = d;
  validate(d);
  assert(
    ["catalog", "preview"].includes(phase) &&
      /^\d+\.\d+\.\d+$/.test(version) &&
      /^[a-f0-9]{64}$/.test(revision),
    "Invalid stage options"
  );
  function foldName(name) {
    return String(name)
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[ʻ‘’'`]/g, "")
      .toLowerCase()
      .trim();
  }

  function validateDefinitions() {
    const errors = [];
    const ids = new Set();
    for (const def of DECK_DEFINITIONS) {
      if (ids.has(def.id)) errors.push(`duplicate deck id ${def.id}`);
      ids.add(def.id);
      if (def.cards.length !== 10)
        errors.push(`${def.id} has ${def.cards.length} cards (need 10 unique)`);
      if (new Set(def.cards.map(foldName)).size !== def.cards.length)
        errors.push(`${def.id} has duplicate cards`);
    }
    for (const floor of [1, 2, 3]) {
      const decks = DECK_DEFINITIONS.filter((d) => d.floor === floor);
      if (!decks.length || !decks[decks.length - 1].id.endsWith("BOSS")) {
        errors.push(`floor ${floor} must end with its BOSS deck`);
      }
    }
    if (errors.length)
      throw new Error(`Invalid definitions:\n  ${errors.join("\n  ")}`);
  }

  async function getSet(client) {
    const { rows } = await client.query(
      `SELECT set_id FROM sets WHERE LOWER(TRIM(name)) = $1 LIMIT 1`,
      [SET_NAME]
    );
    if (!rows.length) throw new Error(`Set "${SET_NAME}" not found`);
    return rows[0].set_id;
  }

  async function loadCharacters(client) {
    const { rows } = await client.query(
      `SELECT character_id, name, special_ability_id FROM characters`
    );
    const byFold = new Map();
    for (const row of rows) {
      const key = foldName(row.name);
      // Prefer an exact-name row if folding collides.
      if (!byFold.has(key)) byFold.set(key, row);
    }
    return {
      find(name) {
        const exact = rows.find((r) => r.name === name);
        return exact ?? byFold.get(foldName(name)) ?? null;
      },
    };
  }

  async function ensureAbility(client) {
    const { rows } = await client.query(
      `INSERT INTO special_abilities (id, name, description, trigger_moments, parameters, sound_effect)
     VALUES ($1, $2, $3, $4::trigger_moment[], '{}'::jsonb, $5)
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name,
       description = EXCLUDED.description,
       trigger_moments = EXCLUDED.trigger_moments,
       sound_effect = EXCLUDED.sound_effect
     RETURNING ability_id`,
      [
        BOSS_ABILITY.id,
        BOSS_ABILITY.name,
        BOSS_ABILITY.description,
        BOSS_ABILITY.triggers,
        BOSS_ABILITY.sound_effect,
      ]
    );
    return rows[0].ability_id;
  }

  async function loadVariant(client, cardVariantId) {
    const { rows } = await client.query(
      `SELECT cv.card_variant_id, cv.image_url, cv.rarity, ch.name AS character_name
     FROM card_variants cv JOIN characters ch ON ch.character_id = cv.character_id
     WHERE cv.card_variant_id = $1`,
      [cardVariantId]
    );
    return rows[0];
  }

  /** Upsert an exclusive variant keyed by (character_id, image_url). Never touches other exclusives. */
  async function upsertExclusiveVariant(
    client,
    characterId,
    def,
    minAppVersion
  ) {
    const existing = await client.query(
      `SELECT card_variant_id FROM card_variants WHERE character_id = $1 AND image_url = $2 LIMIT 1`,
      [characterId, def.image_url]
    );
    if (existing.rows.length) {
      await client.query(
        `UPDATE card_variants
       SET rarity = $2, attack_animation = COALESCE($3, attack_animation),
           is_exclusive = true, min_app_version = $4,
           sound_effect = CASE WHEN $5 THEN $6 ELSE sound_effect END
       WHERE card_variant_id = $1`,
        [
          existing.rows[0].card_variant_id,
          def.rarity,
          def.attack_animation ?? null,
          minAppVersion,
          // Null clears it; a definition that says nothing leaves it alone.
          def.sound_effect !== undefined,
          def.sound_effect || null,
        ]
      );
      return loadVariant(client, existing.rows[0].card_variant_id);
    }
    const { rows } = await client.query(
      `INSERT INTO card_variants (character_id, rarity, image_url, attack_animation, is_exclusive, min_app_version, sound_effect, released_at, created_at)
     VALUES ($1, $2, $3, $4, true, $5, $6, NOW(), NOW())
     RETURNING card_variant_id`,
      [
        characterId,
        def.rarity,
        def.image_url,
        def.attack_animation ?? null,
        minAppVersion,
        def.sound_effect || null,
      ]
    );
    console.log(`  + variant ${def.image_url} (${def.rarity})`);
    return loadVariant(client, rows[0].card_variant_id);
  }

  async function ensureBossCard(
    client,
    setId,
    abilityId,
    characters,
    minAppVersion
  ) {
    let character = characters.find(BOSS_CARD.character_name);
    if (!character) {
      const { rows } = await client.query(
        `INSERT INTO characters (name, description, type, base_power, special_ability_id, set_id, tags, created_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7::text[], NOW(), NOW())
       RETURNING character_id, name, special_ability_id`,
        [
          BOSS_CARD.character_name,
          BOSS_CARD.description,
          BOSS_CARD.type,
          JSON.stringify(BOSS_CARD.base_power),
          abilityId,
          setId,
          BOSS_CARD.tags,
        ]
      );
      character = rows[0];
      console.log(`  + character ${BOSS_CARD.character_name}`);
    } else {
      await client.query(
        `UPDATE characters
       SET description = $2, type = $3, base_power = $4::jsonb, special_ability_id = $5,
           set_id = $6, tags = $7::text[], updated_at = NOW()
       WHERE character_id = $1`,
        [
          character.character_id,
          BOSS_CARD.description,
          BOSS_CARD.type,
          JSON.stringify(BOSS_CARD.base_power),
          abilityId,
          setId,
          BOSS_CARD.tags,
        ]
      );
    }
    return upsertExclusiveVariant(
      client,
      character.character_id,
      BOSS_CARD,
      minAppVersion
    );
  }

  async function ensureSagaVariants(client, characters) {
    const rows = [];
    for (const def of SAGA_VARIANTS) {
      const character = characters.find(def.character_name);
      if (!character)
        throw new Error(`Character "${def.character_name}" not found`);
      rows.push(
        await upsertExclusiveVariant(
          client,
          character.character_id,
          def,
          version
        )
      );
    }
    return rows;
  }

  async function ensureCardBack(client) {
    const { rows } = await client.query(
      `INSERT INTO card_backs (code_key, name, image_url, is_active, created_at, updated_at)
     VALUES ($1, $2, $3, false, NOW(), NOW())
     ON CONFLICT (code_key) DO UPDATE SET image_url = EXCLUDED.image_url, name = EXCLUDED.name,
       is_active = false, updated_at = NOW()
     RETURNING back_id, code_key, name, image_url`,
      [CARD_BACK.code_key, CARD_BACK.name, CARD_BACK.image_url]
    );
    await client.query(
      `INSERT INTO user_owned_card_backs (user_id, back_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [AI_PLAYER_ID, rows[0].back_id]
    );
    return rows[0];
  }

  async function ensureCardBorder(client) {
    const existing = await client.query(
      `SELECT border_id FROM card_borders WHERE name = $1 LIMIT 1`,
      [CARD_BORDER.name]
    );
    let borderId;
    if (existing.rows.length) {
      borderId = existing.rows[0].border_id;
      await client.query(
        `UPDATE card_borders
       SET description = $2, image_url = $3, animation_key = $4,
           character_id = NULL, set_id = NULL, is_active = false, updated_at = NOW()
       WHERE border_id = $1`,
        [
          borderId,
          CARD_BORDER.description,
          CARD_BORDER.image_url,
          CARD_BORDER.animation_key,
        ]
      );
    } else {
      const { rows } = await client.query(
        `INSERT INTO card_borders (name, description, image_url, animation_key, character_id, set_id, is_active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, NULL, NULL, false, NOW(), NOW())
       RETURNING border_id`,
        [
          CARD_BORDER.name,
          CARD_BORDER.description,
          CARD_BORDER.image_url,
          CARD_BORDER.animation_key,
        ]
      );
      borderId = rows[0].border_id;
      console.log(`  + border ${CARD_BORDER.name}`);
    }
    const { rows } = await client.query(
      `SELECT border_id, name, image_url FROM card_borders WHERE border_id = $1`,
      [borderId]
    );
    return rows[0];
  }

  async function ensureTitle(client) {
    for (const t of [FIRST_ATTEMPT_TITLE, CLEAR_TITLE].filter(Boolean)) {
      await client.query(
        `INSERT INTO titles (code_key, name, description, accent, is_active)
       VALUES ($1, $2, $3, $4, false)
       ON CONFLICT (code_key) DO UPDATE SET name = EXCLUDED.name,
         description = EXCLUDED.description, accent = EXCLUDED.accent, is_active = false`,
        [t.code_key, t.name, t.description, t.accent]
      );
    }
  }

  async function ensureFrame(client) {
    await client.query(
      `INSERT INTO avatar_frames (code_key, name, description, sprite_key, sort_order, is_active)
     VALUES ($1, $2, $3, $4, $5, false)
     ON CONFLICT (code_key) DO UPDATE SET name = EXCLUDED.name,
       description = EXCLUDED.description, sprite_key = EXCLUDED.sprite_key, is_active=false`,
      [
        FLAWLESS_FRAME.code_key,
        FLAWLESS_FRAME.name,
        FLAWLESS_FRAME.description,
        FLAWLESS_FRAME.sprite_key,
        FLAWLESS_FRAME.sort_order,
      ]
    );
  }

  async function ensureAiUser(client) {
    const { rows } = await client.query(
      `SELECT 1 FROM users WHERE user_id = $1`,
      [AI_PLAYER_ID]
    );
    if (rows.length) return;
    await client.query(
      `INSERT INTO users (user_id, username, email, password_hash, in_game_currency, gold, gems,
       fate_coins, total_xp, pack_count, created_at, last_login)
     VALUES ($1, 'AI Opponent', 'ai@mythgame.com', 'not_a_real_password', 0, 0, 0, 2, 0, 10, NOW(), NOW())`,
      [AI_PLAYER_ID]
    );
    console.log("  + AI user");
  }

  /**
   * Which variant an AI deck uses for each character: the saga art if one exists,
   * otherwise the plainest released, non-exclusive variant.
   */
  async function buildDeckVariantLookup(
    client,
    characters,
    sagaVariantRows,
    bossRow
  ) {
    const sagaByName = new Map(
      sagaVariantRows.map((r) => [r.character_name, r])
    );
    sagaByName.set(bossRow.character_name, bossRow);

    const needed = [...new Set(DECK_DEFINITIONS.flatMap((d) => d.cards))];
    const lookup = new Map();
    const missing = [];
    for (const name of needed) {
      const character =
        characters.find(name) ??
        (name === BOSS_CARD.character_name ? { name } : null);
      if (!character) {
        missing.push(name);
        continue;
      }
      const saga = sagaByName.get(character.name);
      if (saga) {
        lookup.set(name, saga);
        continue;
      }
      const { rows } = await client.query(
        `SELECT card_variant_id, rarity, image_url FROM card_variants
       WHERE character_id = $1 AND is_exclusive = false AND released_at <= NOW()
       ORDER BY (rarity::text LIKE '%+%'), released_at, card_variant_id
       LIMIT 1`,
        [character.character_id]
      );
      if (!rows.length) {
        missing.push(`${name} (no base variant)`);
        continue;
      }
      lookup.set(name, { ...rows[0], character_name: character.name });
    }
    if (missing.length) throw new Error(`Missing cards: ${missing.join(", ")}`);
    return lookup;
  }

  function deckDisplayName(def) {
    return Array.from(`Saga ${revision.slice(0, 12)}: ${def.id} - ${def.name}`)
      .slice(0, 50)
      .join("");
  }

  /** Create the deck or sync it in place, keeping deck_id stable for existing run maps. */
  async function syncDeck(client, def, lookup, cardBackId) {
    const name = deckDisplayName(def);
    const wanted = def.cards
      .flatMap((c) => [
        lookup.get(c).card_variant_id,
        lookup.get(c).card_variant_id,
      ])
      .sort();

    const found = await client.query(
      `SELECT deck_id FROM decks WHERE user_id = $1 AND name = $2 AND saga_only LIMIT 1`,
      [AI_PLAYER_ID, name]
    );
    let deckId = found.rows[0]?.deck_id;

    if (deckId) {
      const { rows } = await client.query(
        `SELECT uoc.card_variant_id FROM deck_cards dc
       JOIN user_owned_cards uoc ON uoc.user_card_instance_id = dc.user_card_instance_id
       WHERE dc.deck_id = $1`,
        [deckId]
      );
      const current = rows.map((r) => r.card_variant_id).sort();
      await client.query(
        `UPDATE decks SET equipped_card_back_id = $2, last_updated = NOW() WHERE deck_id = $1`,
        [deckId, cardBackId]
      );
      if (JSON.stringify(current) === JSON.stringify(wanted)) {
        console.log(`  = ${name}`);
        return deckId;
      }
      throw Error(
        "Existing deck differs. Refusing to replace instances: " + name
      );
    } else {
      const { rows } = await client.query(
        `INSERT INTO decks (user_id, name, equipped_card_back_id, created_at, last_updated, saga_only)
       VALUES ($1, $2, $3, NOW(), NOW(), true) RETURNING deck_id`,
        [AI_PLAYER_ID, name, cardBackId]
      );
      deckId = rows[0].deck_id;
      console.log(`  + ${name}`);
    }

    const instances = await client.query(
      `INSERT INTO user_owned_cards (user_id, card_variant_id, level, xp, created_at)
     SELECT $1, v, 1, 0, NOW() FROM UNNEST($2::uuid[]) AS v
     RETURNING user_card_instance_id`,
      [AI_PLAYER_ID, wanted]
    );
    await client.query(
      `INSERT INTO deck_cards (deck_id, user_card_instance_id)
     SELECT $1, i FROM UNNEST($2::uuid[]) AS i`,
      [deckId, instances.rows.map((r) => r.user_card_instance_id)]
    );

    const legendaries = def.cards.filter((c) =>
      String(lookup.get(c).rarity).startsWith("legendary")
    );
    if (legendaries.length > 4) {
      throw Error(
        `${name}: ${legendaries.length} unique legendaries (AI max 4)`
      );
    }
    return deckId;
  }

  async function buildAnchors(client, characters) {
    const anchors = [];
    for (const name of LEGENDARY_ANCHORS) {
      const character = characters.find(name);
      const { rows } = await client.query(
        `SELECT card_variant_id,image_url FROM card_variants
       WHERE character_id = $1 AND rarity = 'legendary' AND is_exclusive = false AND released_at <= NOW()
       ORDER BY released_at, card_variant_id LIMIT 1`,
        [character.character_id]
      );
      if (!rows.length)
        throw new Error(`No base legendary variant for anchor ${name}`);
      assert(
        rows[0].image_url === d.base_art[name],
        "Anchor art mismatch: " + name
      );
      anchors.push({
        base_card_id: rows[0].card_variant_id,
        display_name: character.name,
      });
    }
    return anchors;
  }

  validateDefinitions();
  await client.query("SELECT pg_advisory_xact_lock(hashtext('saga-import'))");
  const old = (
    await client.query(
      "SELECT * FROM saga_seasons WHERE season_id=$1 FOR UPDATE",
      [SEASON_ID]
    )
  ).rows[0];
  assert(!old?.published, "Refusing to edit a published saga");
  if (old) {
    assert(
      phase === "preview",
      "Catalog already referenced by a preview. Use preview mode."
    );
    assert(
      !(
        await client.query(
          "SELECT 1 FROM saga_runs WHERE season_id=$1 LIMIT 1",
          [SEASON_ID]
        )
      ).rowCount,
      "Existing player runs reference this season"
    );
  }
  const paths = [BOSS_CARD, ...SAGA_VARIANTS].map((c) => c.image_url);
  const collision = await client.query(
    `
 SELECT 1 FROM characters WHERE name=$1 AND released_at<=now()
 UNION ALL SELECT 1 FROM card_variants WHERE image_url=ANY($2) AND (released_at<=now() OR NOT is_exclusive)
 UNION ALL SELECT 1 FROM special_abilities a JOIN characters c ON c.special_ability_id=a.ability_id
 WHERE a.id=$3 AND c.name<>$1`,
    [BOSS_CARD.character_name, paths, BOSS_ABILITY.id]
  );
  assert(
    !collision.rowCount,
    "Conflict with released or shared catalog content"
  );
  const setId = await getSet(client);
  const ability = await ensureAbility(client);
  let characters = await loadCharacters(client);
  const match = characters.find(BOSS_CARD.character_name);
  assert(
    !match || match.name === BOSS_CARD.character_name,
    "Ambiguous boss name"
  );
  const boss = await ensureBossCard(
    client,
    setId,
    ability,
    characters,
    version
  );
  characters = await loadCharacters(client);
  const variants = await ensureSagaVariants(client, characters);
  const cards = [boss, ...variants];
  const ids = cards.map((c) => c.card_variant_id);
  await client.query(
    "UPDATE characters SET released_at='9999-01-01T00:00:00Z',min_app_version=$2 WHERE character_id=$1",
    [characters.find(BOSS_CARD.character_name).character_id, version]
  );
  await client.query(
    "UPDATE card_variants SET released_at='9999-01-01T00:00:00Z',min_app_version=$2 WHERE card_variant_id=ANY($1)",
    [ids, version]
  );
  const summary = {
    phase,
    season: SEASON_ID,
    revision,
    version,
    cards: ids.length,
  };
  if (phase === "catalog") return summary;
  const conflict = await client.query(
    `SELECT 1 FROM card_backs WHERE code_key=$1 AND is_active
 UNION ALL SELECT 1 FROM card_borders WHERE name=$2 AND is_active
 UNION ALL SELECT 1 FROM titles WHERE code_key=ANY($3) AND is_active
 UNION ALL SELECT 1 FROM avatar_frames WHERE code_key=$4 AND is_active`,
    [
      CARD_BACK.code_key,
      CARD_BORDER.name,
      [FIRST_ATTEMPT_TITLE?.code_key, CLEAR_TITLE?.code_key],
      FLAWLESS_FRAME?.code_key,
    ]
  );
  assert(!conflict.rowCount, "Refusing to change an active cosmetic");
  await ensureAiUser(client);
  const back = await ensureCardBack(client);
  const border = await ensureCardBorder(client);
  await ensureTitle(client);
  if (FLAWLESS_FRAME) await ensureFrame(client);
  const shop = d.shop.map((item) => {
    const metadata =
      item.type === "pack"
        ? { quantity: 1 }
        : item.type === "card_back"
        ? { card_back_code_key: back.code_key }
        : item.type === "card_border"
        ? { border_id: border.border_id }
        : {
            card_variant_id: cards.find(
              (c) => c.image_url === item.preview_image_url
            ).card_variant_id,
          };
    return { ...item, metadata };
  });
  const anchors = await buildAnchors(client, characters);
  const lookup = await buildDeckVariantLookup(
    client,
    characters,
    variants,
    boss
  );
  const pools = { floor_1: [], floor_2: [], floor_3: [] };
  for (const [name, variant] of lookup) {
    if (!cards.some((c) => c.card_variant_id === variant.card_variant_id))
      assert(
        d.base_art[name] === variant.image_url,
        "Base card art mismatch: " + name
      );
  }
  for (const def of DECK_DEFINITIONS) {
    assert(
      new Set(def.cards.map((c) => lookup.get(c).card_variant_id)).size === 10,
      "Duplicate resolved cards " + def.id
    );
    pools["floor_" + def.floor].push(
      await syncDeck(client, def, lookup, back.back_id)
    );
  }
  const configs = {
    floor_1: {},
    floor_2: {},
    floor_3: {
      clear_title: CLEAR_TITLE?.code_key,
      first_attempt_title: FIRST_ATTEMPT_TITLE?.code_key,
      flawless_frame: FLAWLESS_FRAME?.code_key,
    },
  };
  await client.query(
    `INSERT INTO saga_seasons(season_id,season_name,start_date,end_date,seasonal_mechanic,
 legendary_anchors,enemy_decks,boss_configs,shop_items,theme,min_app_version,revision,published,rotation_order)
 VALUES ($1,$2,now()+interval '100 years',now()+interval '101 years',$3,$4,$5,$6,$7,$8,$9,$10,false,NULL)
 ON CONFLICT(season_id) DO UPDATE SET season_name=$2,seasonal_mechanic=$3,legendary_anchors=$4,
 enemy_decks=$5,boss_configs=$6,shop_items=$7,theme=$8,min_app_version=$9,revision=$10,rotation_order=NULL,
 start_date=EXCLUDED.start_date,end_date=EXCLUDED.end_date,updated_at=now()`,
    [
      SEASON_ID,
      SEASON_NAME,
      ...[
        { ...SEASONAL_MECHANIC, rewards: d.rewards },
        anchors,
        pools,
        configs,
        shop,
        THEME,
      ].map((x) => JSON.stringify(x)),
      version,
      revision,
    ]
  );
  return { ...summary, offers: shop.length, decks: DECK_DEFINITIONS.length };
}
module.exports = { stage };
