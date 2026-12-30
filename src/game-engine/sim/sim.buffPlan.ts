import { GameState } from "../../types/game.types";
import { EffectType } from "../../types/card.types";
import { getPlayer, isPlayableEmptyCell } from "../game.validators";
import { isEdgeFaulted } from "../battleMechanic.faults";
import { abilityKey } from "./sim.tactics";
import { SimMove } from "./sim.types";

const edges = [
  [0, -1, "top", "bottom"],
  [1, 0, "right", "left"],
  [0, 1, "bottom", "top"],
  [-1, 0, "left", "right"],
] as const;

// Count only threshold crossings, not raw power totals. The move must
// actually flip the neighbor in the simulated result. Check the same
// instance so displacement and destruction aren't credited as captures.
export function buffPlan(
  before: GameState,
  after: GameState,
  me: string,
  move: SimMove
) {
  const card = before.hydrated_card_data_cache?.[move.cardId];
  if (!card) return 0;
  const buffs = card.temporary_effects.filter(
    (e) => e.type === EffectType.Buff && e.duration > 0
  );
  const { x, y } = move.position;
  let converted = 0;
  if (buffs.length)
    for (const [dx, dy, side, opposite] of edges) {
      const enemy = before.board[y + dy]?.[x + dx]?.card;
      const captured = after.board[y + dy]?.[x + dx]?.card;
      if (
        !enemy ||
        enemy.owner === me ||
        captured?.owner !== me ||
        captured.user_card_instance_id !== enemy.user_card_instance_id ||
        isEdgeFaulted(before, move.position, side)
      )
        continue;
      const margin = card.current_power[side] - enemy.current_power[opposite];
      if (
        margin > 0 &&
        margin <= buffs.reduce((n, e) => n + (e.power[side] ?? 0), 0)
      )
        converted++;
    }
  const hand = getPlayer(before, me).hand.filter((id) => id !== move.cardId);
  let future = 0,
    defense = 0;
  const opposing =
    before.player1.user_id === me ? before.player2 : before.player1;
  const pool = [...opposing.hand, ...opposing.deck];
  for (const [row, cells] of after.board.entries())
    for (const [col, tile] of cells.entries()) {
      const ally = tile.card;
      const old = before.board[row][col].card;
      if (
        !ally ||
        ally.owner !== me ||
        !old ||
        old.user_card_instance_id !== ally.user_card_instance_id ||
        old.owner !== me
      )
        continue;
      for (const [dx, dy, side, opposite] of edges) {
        const adjacent = after.board[row + dy]?.[col + dx];
        if (
          ally.current_power[side] <= old.current_power[side] ||
          !adjacent ||
          !isPlayableEmptyCell(adjacent) ||
          isEdgeFaulted(after, { x: col, y: row }, side)
        )
          continue;
        // Use the aggregate unseen pool, never the real opposing hand.
        const stopped = pool.filter((id) => {
          const attack =
            before.hydrated_card_data_cache?.[id]?.current_power[opposite];
          return (
            attack !== undefined &&
            attack > old.current_power[side] &&
            attack <= ally.current_power[side]
          );
        }).length;
        defense += stopped / Math.max(1, pool.length);
      }
    }
  for (const id of hand) {
    const a = before.hydrated_card_data_cache?.[id],
      b = after.hydrated_card_data_cache?.[id];
    if (!a || !b || !getPlayer(after, me).hand.includes(id)) continue;
    let best = 0;
    for (const [dx, dy, side, opposite] of edges) {
      if (b.current_power[side] <= a.current_power[side]) continue;
      for (const [row, cells] of after.board.entries())
        for (const [col, tile] of cells.entries()) {
          const target = after.board[row + dy]?.[col + dx]?.card;
          if (
            !target ||
            target.owner === me ||
            !isPlayableEmptyCell(tile) ||
            isEdgeFaulted(after, { x: col, y: row }, side)
          )
            continue;
          if (
            a.current_power[side] <= target.current_power[opposite] &&
            b.current_power[side] > target.current_power[opposite]
          )
            best = 1;
        }
    }
    future += best;
  }
  return Math.min(0.22, 0.09 * converted + 0.05 * future + 0.12 * defense);
}

// Keep supported engines instead of always recycling the two weakest
// stat totals. Never consult deck order or the opponent's hand.
export function preserveSetup(s: GameState, me: string, proposed: string[]) {
  const player = getPlayer(s, me);
  const key = (id: string) => abilityKey(s.hydrated_card_data_cache?.[id]);
  const cards = [...player.hand, ...player.deck];
  const count = (...keys: string[]) =>
    cards.filter((id) => keys.includes(key(id) ?? "")).length;
  const guard = "kaahupahau_harbor_guardian";
  const support = [
    "tyr_binding_justice",
    "hiaka_cleansing_hula",
    "hachiman_warriors_aura",
  ];
  const keep = new Set(
    player.hand.filter((id) => !proposed.includes(id)).map(key)
  );
  return proposed.filter((id) => {
    const ability = key(id);
    if (!ability) return true;
    if (ability === guard && (count(...support) > 0 || count(guard) > 1))
      return false;
    if (keep.has(ability)) return true;
    const valuable =
      (support.includes(ability) && count(guard) > 0) ||
      [
        "tsukuyomi_moons_balance",
        "kanaloa_tide_ward",
        "odin_foresight",
        "tawara_piercing_shot",
      ].includes(ability) ||
      (ability === "mooinanea_sacred_spring" &&
        count("njord_sea", "hauwahine_rains_blessing") >= 2) ||
      (ability === "pele_lava_field" &&
        count("kamapuaa_wild_shift", "ragnarok_worlds_end", "surtr_flames") >=
          2);
    if (valuable) keep.add(ability);
    return !valuable;
  });
}
