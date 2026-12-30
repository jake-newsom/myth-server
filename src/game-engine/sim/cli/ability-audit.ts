// Run from myth-server. Reports engine coverage separately from model coverage.
import { readFileSync } from "fs";
import { abilities, combatResolvers } from "../../abilities";
import { ABILITY_RULES } from "../../ai.rules.catalog";
import { AI_CONFIG } from "../../../config/constants";
import { EncoderVocab } from "../sim.encoder";

const groups: Record<string, string> = {
  protection:
    "baldr_immune heimdall_block jormungandr_shell kaahupahau_harbor_guardian kamohoalii_oceans_shield kane_pure_waters lono_fertile_ground",
  control:
    "hel_soul urashima_time_shift namazu_earthshaker ragnarok_worlds_end",
  terrain:
    "bragi_inspire hauwahine_rains_blessing jorogumo_web_curse kamapuaa_wild_shift kapo_hex_field kupua_dual_aspect mooinanea_sacred_spring pele_lava_field poliahu_icy_presence",
  movement:
    "laamaomao_gale_aura nightmarchers_dread_aura ran_pull te_parata_undertow ukupanipo_feast_or_famine",
  capture:
    "fenrir_devourer_surge loki_flip ryujin_tidal_sweep susanoo_storm_breaker tawara_piercing_shot surtr_flames vidar_vengeance",
  scaling:
    "benkei_steadfast_guard freyja_bless ku_war_stance minamoto_demon_bane momotaro_allies_rally sigurd_slayer urd_past_weaves vali_revenge",
  conditional:
    "brynhildr_valk freyr_peace hrungnir_worthy kanehekili_thunderous_omen kintaro_beast_friend njord_sea thrym_demand ushi_oni_shore_fury yamabiko_echo_power yamata_many_heads ymir_isolation",
  debuff:
    "fafnir_venom frigg_bless futakuchi_onna_vengeful_bite gashadokuro_bone_chill milu_spirit_bind nopperabo_erase_face nurarihyon_slipstream okuriinu_hunters_mark skadi_freeze thor_push tsukuyomi_moons_balance tyr_binding_justice yuki_onna_frost_row",
  support:
    "amaterasu_radiant_blessing eir_heal gunnr_war hachiman_warriors_aura hiaka_cleansing_hula kanaloa_tide_ward maui_sun_trick odin_foresight sleipnir_swift_messenger verdandi_present",
};
const vocab: EncoderVocab = JSON.parse(
  readFileSync("content/ai/" + AI_CONFIG.NEURAL.VOCAB_FILE, "utf8")
);
const ids = new Set([
  ...Object.keys(abilities),
  ...Object.keys(combatResolvers),
  ...vocab.abilities,
]);
const rows = [...ids].sort().map((id) => ({
  id,
  category:
    Object.keys(groups).find((g) => groups[g].split(" ").includes(id)) ??
    "unclassified",
  engine: !!(abilities[id] || combatResolvers[id]),
  model: vocab.abilities.includes(id),
  legacyTiming: ABILITY_RULES[id]?.timing ?? null,
}));
console.table(rows);
const gaps = rows.filter(
  (r) => !r.model || !r.engine || r.category === "unclassified"
);
console.log(
  "Coverage gaps",
  gaps.map((r) => r.id)
);
process.exit(
  rows.some((r) => r.category === "unclassified" || !r.engine) ? 1 : 0
);
