// Used by both the local Composer and CLI. The caller runs TS via tsx/ts-node.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const {
  generateSagaNodeMap,
} = require("../src/services/sagaMapGeneration.service");
const {
  validateBattleMechanics,
} = require("../src/game-engine/battleMechanics");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const SOUND = /^[a-zA-Z0-9_-]+\.(mp3|m4a|aac|ogg|wav)$/;
/** Every sound a saga can set: what it is for, where it lives in the definition. */
function sounds(d) {
  const mechanics = new Set(
    [
      ...(d.SEASONAL_MECHANIC.mechanics || []),
      ...Object.values(d.SEASONAL_MECHANIC.floors).flatMap((f) => [
        ...f.battle,
        ...f.boss,
      ]),
    ].map((m) => m.id)
  );
  const cue = (id, slot) =>
    mechanics.has(id) ? d.SEASONAL_MECHANIC.sfx?.[id]?.[slot] : undefined;
  return [
    d.BOSS_ABILITY.sound_effect,
    ...[d.BOSS_CARD, ...d.SAGA_VARIANTS].map((c) => c.sound_effect),
    cue("fault_lines", "warning"),
    cue("fault_lines", "rupture"),
  ].filter(Boolean);
}
const assetRoot = path.resolve(__dirname, "../../myth/public/assets");
function definitionPath(id) {
  assert(
    typeof id === "string" && /^[a-z][a-z0-9_]{2,54}$/.test(id),
    "Invalid saga ID"
  );
  return path.join(__dirname, id + ".json");
}
function read(id) {
  const data = JSON.parse(fs.readFileSync(definitionPath(id), "utf8"));
  assert(data.SEASON_ID === id, "Definition ID mismatch");
  return data;
}
function pools(d) {
  return Object.fromEntries(
    [1, 2, 3].map((f) => [
      "floor_" + f,
      d.DECK_DEFINITIONS.filter((t) => t.floor === f).map((t) => t.id),
    ])
  );
}
function generate(d) {
  return generateSagaNodeMap(pools(d), d.THEME);
}
function validate(d) {
  definitionPath(d.SEASON_ID);
  const unique = (a) => a.length === new Set(a).size;
  const number = (v, min, max) =>
    Number.isSafeInteger(v) && v >= min && v <= max;
  const decks = d.DECK_DEFINITIONS;
  assert(
    d.SEASON_NAME.trim() && d.BOSS_CARD.character_name.trim(),
    "Missing name"
  );
  assert(
    d.LEGENDARY_ANCHORS.length === 3 && unique(d.LEGENDARY_ANCHORS),
    "Select three different anchors"
  );
  assert(unique(decks.map((t) => t.id)), "Duplicate deck ID");
  for (const t of decks) {
    assert(
      [1, 2, 3].includes(t.floor) &&
        t.name.trim() &&
        t.cards.length === 10 &&
        unique(t.cards.map((n) => n.trim().toLowerCase())) &&
        t.cards.every((n) => n.trim()),
      t.id + " needs ten different characters"
    );
  }
  for (const f of [1, 2, 3]) {
    const ids = pools(d)["floor_" + f];
    assert(
      ids.length >= 2 &&
        ids.at(-1) === f + "-BOSS" &&
        ids.filter((id) => id.endsWith("BOSS")).length === 1,
      "Boss must be last on floor " + f
    );
    assert(
      d.THEME.floors[f].theme.trim() && d.THEME.floors[f].boss_name.trim(),
      "Missing floor name"
    );
    for (const kind of ["battle", "boss"]) {
      const list = d.SEASONAL_MECHANIC.floors[f][kind];
      validateBattleMechanics(list);
      for (const m of list) {
        assert(!("persist" in m), "Fault persistence is permanent");
        for (const [key, v] of Object.entries(m))
          if (key !== "id") assert(number(v, 0, 64), "Invalid " + key);
      }
    }
  }
  assert(
    decks
      .find((t) => t.id === "3-BOSS")
      .cards.includes(d.BOSS_CARD.character_name),
    "Final boss must include the boss card"
  );
  validateBattleMechanics(d.SEASONAL_MECHANIC.mechanics);
  for (const name of sounds(d))
    assert(SOUND.test(name), "Invalid sound file name " + name);
  const cards = [d.BOSS_CARD, ...d.SAGA_VARIANTS];
  assert(
    unique(cards.map((x) => x.image_url)) &&
      unique(cards.map((x) => x.character_name)),
    "Duplicate art or character"
  );
  assert(
    d.shop.length && unique(d.shop.map((x) => x.id)),
    "Empty shop or duplicate item ID"
  );
  for (const item of d.shop) {
    const { id, type, cost, max_quantity: q, preview_image_url: url } = item;
    assert(
      /^[a-z0-9_-]+$/.test(id) &&
        number(cost, 1, 100000) &&
        number(q, 1, type === "pack" ? 100 : 1),
      "Invalid offer " + id
    );
    const expected = {
      card_back: [d.CARD_BACK],
      card_border: [d.CARD_BORDER],
      art_variant: d.SAGA_VARIANTS,
      seasonal_card: [d.BOSS_CARD],
    };
    assert(
      type === "pack" || expected[type]?.some((x) => x.image_url === url),
      "Missing grant target " + id
    );
  }
  assert(
    unique(
      d.shop.filter((i) => i.type !== "pack").map((i) => i.preview_image_url)
    ),
    "Duplicate grant target"
  );
  for (const key of [
    "easy_win",
    "hard_win",
    "boss_win",
    "loss",
    "random_win",
    "floor_1_clear",
    "floor_2_clear",
    "full_run_clear",
  ])
    assert(number(d.rewards[key], 0, 1000), "Missing reward " + key);
  assert(d.THEME.set_id === d.SET_NAME, "Theme and card set must match");
  assert(
    d.BOSS_ABILITY.id && d.BOSS_ABILITY.triggers?.length,
    "Missing boss ability"
  );
  for (const v of Object.values(d.rewards))
    assert(number(v, 0, 1000), "Invalid Echoes reward");
  return generate(d);
}
function inventory(d, root = assetRoot) {
  const files = new Map();
  function add(name, delivery) {
    assert(
      typeof name === "string" &&
        /^(cards|audio|borders|tables|effects\/saga|sagas|profile)\/[a-zA-Z0-9_./-]+\.(webp|png|mp3|m4a|aac|ogg|wav)$/.test(
          name
        ) &&
        !name.includes("..") &&
        !name.includes("//"),
      "Invalid asset " + name
    );
    const full = path.join(root, name);
    let bytes;
    if (fs.existsSync(full)) {
      assert(
        fs.realpathSync(full).startsWith(fs.realpathSync(root) + path.sep),
        "Asset outside root"
      );
      bytes = fs.readFileSync(full);
    }
    files.set(name, {
      path: name,
      delivery,
      bytes: bytes?.length || 0,
      sha256: bytes?.length ? sha(bytes) : null,
    });
  }
  for (const image of Object.values(d.base_art))
    add("cards/" + image, "bundle");
  for (const c of [d.BOSS_CARD, ...d.SAGA_VARIANTS]) {
    add("cards/" + c.image_url, "patch");
    add("cards/" + c.image_url.replace(/(\.\w+)$/, "-mask-alpha$1"), "patch");
  }
  for (const file of [
    d.CARD_BACK.image_url,
    d.CARD_BORDER.image_url,
    d.THEME.table_bg,
  ])
    add(file, "patch");
  for (const name of sounds(d)) add("audio/sfx/" + name, "patch");
  add(d.THEME.map_bg.replace(/^\/assets\//, ""), "bundle");
  if (d.FLAWLESS_FRAME) add("profile/frames.webp", "bundle");
  for (const file of d.effects) add(file, "bundle");
  // Switching a floor's mechanic brings its VFX dependencies along.
  const mechanicIds = new Set(
    Object.values(d.SEASONAL_MECHANIC.floors)
      .flatMap((f) => [...f.battle, ...f.boss])
      .map((m) => m.id)
  );
  for (const slug of ["maelstrom", "fault_lines"]) {
    if (mechanicIds.has(slug))
      for (const file of require("./mechanic-assets.json")[slug])
        add(file, "bundle");
  }
  return [...files.values()].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  );
}
function review(d, root = assetRoot) {
  const map = validate(d);
  const files = inventory(d, root);
  const issues = files.filter((x) => !x.sha256).map((x) => "Missing " + x.path);
  const frame = d.FLAWLESS_FRAME?.sprite_key;
  if (frame) {
    const source = path.resolve(
      __dirname,
      "../../myth/src/components/profile/profileSprites.ts"
    );
    if (
      !/^[a-z0-9_]+$/.test(frame) ||
      !fs.existsSync(source) ||
      !new RegExp("^\\s*" + frame + ":\\s*\\[", "m").test(
        fs.readFileSync(source, "utf8")
      )
    )
      issues.push("Unmapped frame " + frame);
  }
  const revision = sha(JSON.stringify({ definition: d, files }));
  return { revision, files, issues, map };
}
module.exports = {
  read,
  definitionPath,
  generate,
  validate,
  inventory,
  review,
  sha,
  assetRoot,
  SOUND,
  assert,
};
