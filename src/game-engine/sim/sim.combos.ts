import { GameState, TileTerrain } from "../../types/game.types";
import { InGameCard } from "../../types/card.types";
import { getCardTotalPower, getCardTotalPowerAtPlay, isSilenced } from "../ability.utils";
import { getPlayer, isPlayableEmptyCell } from "../game.validators";
import { isEdgeFaulted } from "../battleMechanic.faults";
import { abilityKey } from "./sim.tactics";
import { SimMove } from "./sim.types";

const guardian = "kaahupahau_harbor_guardian";
const loki = "loki_flip";
const lavaMaker = "kamapuaa_wild_shift";
const convert = "poliahu_icy_presence";
const kupua = "kupua_dual_aspect";
const pele = "pele_lava_field";
const trickster = (c: InGameCard) =>
  c.base_card_data.tags?.some((t) => t.toLowerCase() === "trickster");
const ready = (c: InGameCard) =>
  !isSilenced(c) &&
  Math.min(
    c.current_power.left,
    c.current_power.right,
    c.current_power.top,
    c.current_power.bottom
  ) >= 3;
const directions = [
  [1, 0, "right", "left"],
  [-1, 0, "left", "right"],
  [0, 1, "bottom", "top"],
  [0, -1, "top", "bottom"],
] as const;

// Score only public tiles and cards already held before the move.
// A setup can enter the shortlist, but a bad reply can still refute it.
export function comboPreference(s: GameState, me: string, move: SimMove) {
  const hand = getPlayer(s, me)
    .hand.map((id) => s.hydrated_card_data_cache?.[id])
    .filter((c): c is InGameCard => !!c);
  const card = hand.find((c) => c.user_card_instance_id === move.cardId);
  if (!card || isSilenced(card)) return 0;
  const id = abilityKey(card);
  const rest = hand.filter((c) => c !== card);
  const held = (key: string) =>
    rest.some((c) => abilityKey(c) === key && !isSilenced(c));
  const cells = s.board.flat();
  const spaces = cells.filter(isPlayableEmptyCell).length;
  if (spaces <= 3) return 0;
  const allies = cells.flatMap((t) => (t.card?.owner === me ? [t.card] : []));
  const enemies = cells.filter((t) => t.card && t.card.owner !== me).length;
  const active = (key: string) =>
    allies.some((c) => abilityKey(c) === key && !isSilenced(c));
  const { x, y } = move.position;
  const corner =
    (x === 0 || x === s.board[y].length - 1) &&
    (y === 0 || y === s.board.length - 1);
  const opponent = s.player1.user_id === me ? s.player2 : s.player1;
  // Only the aggregate unseen pool is available. Never distinguish a
  // hidden hand card from a draw. Tide Ward can break equal-power ties.
  const unseen =
    id === guardian
      ? [...opponent.hand, ...opponent.deck]
          .map((i) => s.hydrated_card_data_cache?.[i])
          .filter((c): c is InGameCard => !!c)
      : [];
  const attackers = unseen.filter(
    (c) => abilityKey(c) === guardian && ready(c)
  );
  const tides = unseen.filter(
    (c) => abilityKey(c) === "kanaloa_tide_ward" && !isSilenced(c)
  ).length;
  const ownTide = rest.filter(
    (c) => abilityKey(c) === "kanaloa_tide_ward" && !isSilenced(c)
  ).length;
  let exposed = false;
  let recaptureLanes = 0;
  let open = 0,
    paired = false,
    wall = 0;
  for (const [dx, dy, side, opposite] of directions) {
    const tile = s.board[y + dy]?.[x + dx];
    if (!tile || isEdgeFaulted(s, move.position, side)) continue;
    if (isPlayableEmptyCell(tile)) {
      open++;
      if (
        tides &&
        attackers.some(
          (c) =>
            c.current_power[opposite] + 1 > card.current_power[side] + ownTide
        )
      )
        exposed = true;
      if (
        rest.some(
          (c) =>
            c.current_power[opposite] +
              (abilityKey(c) === "kanaloa_tide_ward" ? 0 : ownTide) >
            card.current_power[side] + ownTide
        )
      )
        recaptureLanes++;
    }
    if (tile.card?.owner === me) {
      if (abilityKey(tile.card) === guardian && ready(tile.card)) paired = true;
      if (trickster(tile.card)) wall++;
    }
  }
  const guards = allies.filter(
    (c) => abilityKey(c) === guardian && !isSilenced(c)
  );
  let bonus = 0;
  if (id === guardian && ready(card)) {
    // The attacker occupies one approach. A lone winning edge may be
    // the one they take, so count independent recapture lanes.
    if (corner && open === 2 && recaptureLanes === 2) bonus += 0.14;
    else if (corner && open >= 2 && recaptureLanes) bonus += 0.05;
    if (exposed && !guards.some(ready) && opponent.hand.length >= 2) {
      const n = unseen.length,
        k = opponent.hand.length;
      const risk = Math.min(
        1,
        (attackers.length * tides * k * (k - 1)) / (n * (n - 1))
      );
      bonus -= Math.min(0.3, 1.5 * risk);
    }
    if (guards.some(ready)) bonus += 0.15 + (paired ? 0.05 : 0);
    if (
      [
        "hachiman_warriors_aura",
        "tyr_binding_justice",
        "hiaka_cleansing_hula",
        guardian,
      ].some((k) => held(k) || active(k))
    )
      bonus += 0.09;
    if (
      s.board[y].some(
        (t) =>
          t.card?.owner === me &&
          abilityKey(t.card) === "hachiman_warriors_aura" &&
          !isSilenced(t.card)
      )
    )
      bonus += 0.06;
  }
  if (guards.length) {
    if (
      id === "hachiman_warriors_aura" &&
      s.board[y].some((t) => t.card && guards.includes(t.card))
    )
      bonus += 0.14;
    if (id === "tyr_binding_justice" || id === "hiaka_cleansing_hula")
      bonus += guards.some((c) => !ready(c)) ? 0.16 : 0.08;
  }
  if (id === loki) {
    const count = allies.filter(trickster).length + Number(!!trickster(card));
    // Each controlled Trickster gives one roll. A second Loki can clean up.
    if (enemies < 2 || count < 2) bonus -= 0.15;
    else if (enemies >= 3 && count >= 3) bonus += held(loki) ? 0.15 : 0.07;
  } else if (held(loki)) {
    if (trickster(card)) bonus += open <= 1 ? 0.14 : open === 2 ? 0.08 : 0.02;
    bonus += Math.min(2, wall) * 0.04;
  }
  if (id === "tsukuyomi_moons_balance" && spaces >= 9)
    bonus += 0.12 + (open <= 2 ? 0.05 : 0);
  if (id === "kanaloa_tide_ward" && spaces > 4) {
    const wards = cells.filter((t) =>
      t.card?.temporary_effects.some(
        (e) => e.name === "Tide Ward" && e.data?.sourceCardId === move.cardId
      )
    ).length;
    bonus -= wards >= 3 && spaces <= 6 ? 0.04 : 0.19;
  }
  const lava = cells.filter(
    (t) => t.tile_effect?.terrain === TileTerrain.Lava
  ).length;
  const water = cells.filter(
    (t) => t.tile_effect?.terrain === TileTerrain.Ocean
  ).length;
  if (id === lavaMaker || id === "ragnarok_worlds_end") {
    if (held(pele) || active(pele)) bonus += 0.14;
    if (held(convert) && lava < 2) bonus += 0.08;
  }
  if (id === convert) {
    if (lava >= 2 && held(kupua)) bonus += 0.16;
    if (
      !water &&
      !lava &&
      (held(lavaMaker) || held("ragnarok_worlds_end") || active(lavaMaker))
    )
      bonus -= 0.13;
  }
  if (id === kupua && enemies) {
    if (water >= 3) bonus += 0.09;
    else if (held(convert) && lava >= 2) bonus -= 0.16;
  }
  return Math.max(-0.24, Math.min(0.3, bonus));
}

export function preferCombo(value: number, bonus: number) {
  return !bonus || Math.abs(value) >= 1
    ? value
    : Math.tanh(Math.atanh(value) + bonus);
}

// After an actual simulated placement, count only guardians that can
// still pay for protection. Mutual protection applies board-wide.
export function guardianControl(state: GameState, me: string) {
  let mine = 0,
    theirs = 0;
  for (const row of state.board)
    for (const { card } of row) {
      if (card && abilityKey(card) === guardian && ready(card)) {
        if (card.owner === me) mine++;
        else theirs++;
      }
    }
  return Number(mine >= 2) - Number(theirs >= 2);
}

// Small timing preferences for nonterminal lines. Use the board before
// placement for access and the resolved board for protection and ownership.
export function disruptionPreference(
  state: GameState, next: GameState, me: string, move: SimMove
) {
  const id = abilityKey(state.hydrated_card_data_cache?.[move.cardId]);
  if (id === "frigg_bless") {
    const opponent = state.player1.user_id === me ? state.player2 : state.player1;
    if (!opponent.hand.length) return -0.12;
    const allies = state.board.flatMap(row => row.map(cell => cell.card))
      .filter((c): c is InGameCard => !!c && c.owner === me && c.base_card_data.name === "Baldr");
    const bounced = getPlayer(state, me).hand.some(key => {
      const c = state.hydrated_card_data_cache?.[key];
      return c?.base_card_data.name === "Baldr" && c.defeats?.length;
    });
    // The engine already includes the +3 once Baldr has been defeated.
    return !bounced && allies.length && allies.every(c => !c.defeats?.length) ? -0.06 : 0;
  }
  const shot = id === "tawara_piercing_shot";
  if (!shot && id !== "urashima_time_shift") return 0;
  if (!move.targetPosition) return -0.14;
  const { x, y } = move.targetPosition;
  const target = state.board[y][x].card;
  if (!target) return 0;
  const after = next.board[y][x].card;
  const walled = !directions.some(([dx, dy]) => {
    const cell = state.board[y + dy]?.[x + dx];
    return cell && isPlayableEmptyCell(cell);
  });
  const activeGuardian = abilityKey(target) === guardian && ready(target);
  if (shot) {
    if (after?.owner !== me) return -0.08;
    return (walled ? 0.13 : 0) + (activeGuardian ? 0.12 : 0);
  }
  if (!abilityKey(target) || isSilenced(target)) return -0.12;
  if (!activeGuardian) return 0;
  const enemies = next.board.flat().filter(({card}) => card && card.owner !== me);
  const protectors = enemies.filter(({card}) => card && abilityKey(card) === guardian && ready(card));
  // A lone remaining guardian cannot protect itself. Two still cover each other.
  if (protectors.length >= 2) return 0;
  const flippedGuardian = state.board.some((row, j) => row.some(({card}, i) =>
    card && card.owner !== me && abilityKey(card) === guardian &&
    ready(card) && next.board[j][i].card?.owner === me
  ));
  if (flippedGuardian) return 0.2;
  // Look for a held follow-up against an ally the silence exposed.
  const hand = getPlayer(state, me).hand
    .filter(key => key !== move.cardId)
    .map(key => state.hydrated_card_data_cache?.[key]);
  const followUp = next.board.some((row, j) => row.some((cell, i) => {
    const enemy = cell.card;
    if (!enemy || enemy.owner === me || (x === i && y === j)) return false;
    if (protectors.length && cell !== protectors[0]) return false;
    return hand.some(c => c && (
      (abilityKey(c) === "tawara_piercing_shot" && !isSilenced(c) &&
        getCardTotalPowerAtPlay(c) > getCardTotalPower(enemy)) ||
      directions.some(([dx, dy, facing, attack]) => {
        const tile = next.board[j + dy]?.[i + dx];
        return tile && isPlayableEmptyCell(tile) &&
          !isEdgeFaulted(next, { x: i, y: j }, facing) &&
          c.current_power[attack] > enemy.current_power[facing];
      })
    ));
  }));
  if (!followUp) return 0;
  return walled ? 0.12 : 0.06;
}
