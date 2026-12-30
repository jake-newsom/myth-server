import { undertowTargets } from "../undertow";
import { getPlayer, isPlayableEmptyCell } from "../game.validators";
import {
  isEdgeFaulted,
  scoreFaultLine,
  edgeKey,
} from "../battleMechanic.faults";
import { GameState, BoardPosition } from "../../types/game.types";
import { EffectType, InGameCard } from "../../types/card.types";
import {
  getCardTotalPower,
  getCardTotalPowerAtPlay,
  isSilenced,
} from "../ability.utils";
import { sideTowards } from "../battleMechanic.faults";
import { SimMove } from "./sim.types";

export function abilityKey(card: InGameCard | undefined) {
  const a = card?.base_card_data.special_ability;
  return a?.id ?? a?.ability_id;
}

export function targetedMoves(state: GameState, moves: SimMove[]): SimMove[] {
  const cache = state.hydrated_card_data_cache;
  return moves.flatMap((move) => {
    const card = cache?.[move.cardId];
    if (!card) return [move];
    const id = abilityKey(card);
    const targets: BoardPosition[] = [];
    if (id === "te_parata_undertow") {
      targets.push(...undertowTargets(state.board, card.owner, move.position));
    } else if (id === "namazu_earthshaker") {
      const { x, y } = move.position;
      for (const target of [
        { x: x + 1, y },
        { x: x - 1, y },
        { x, y: y + 1 },
        { x, y: y - 1 },
      ]) {
        if (sideTowards(state, move.position, target)) targets.push(target);
      }
    } else if (id === "tawara_piercing_shot" || id === "urashima_time_shift") {
      const limit =
        id === "tawara_piercing_shot"
          ? getCardTotalPowerAtPlay(card)
          : Infinity;
      state.board.forEach((row, y) =>
        row.forEach(({ card: enemy }, x) => {
          if (
            enemy &&
            enemy.owner !== card.owner &&
            getCardTotalPower(enemy) < limit
          )
            targets.push({ x, y });
        })
      );
    }
    return targets.length
      ? targets.map((targetPosition) => ({ ...move, targetPosition }))
      : [move];
  });
}

type Candidate = { move: SimMove; next: GameState; v: number };

const sides = [
  ["top", "bottom", 0, -1],
  ["right", "left", 1, 0],
  ["bottom", "top", 0, 1],
  ["left", "right", -1, 0],
] as const;

// Ordering heuristic only. Engine simulation still resolves locks, defeat
// prevention, terrain and triggers before any actual evaluation.
export function capturePriority(state: GameState, move: SimMove, me: string) {
  const p = state.hydrated_card_data_cache?.[move.cardId]?.current_power;
  if (!p) return 0;
  const { x, y } = move.position;
  let count = 0;
  for (const [side, opposite, dx, dy] of sides) {
    const c = state.board[y + dy]?.[x + dx]?.card;
    if (
      c &&
      c.owner !== me &&
      p[side] > c.current_power[opposite] &&
      !isEdgeFaulted(state, move.position, side)
    )
      count++;
  }
  return count;
}

export function distinctPlacements(
  state: GameState,
  me: string,
  moves: SimMove[]
) {
  if (state.saga_context) return moves;
  const player = getPlayer(state, me);
  const keys = new Set<string>();
  const skip = new Set<string>();
  for (const id of player.hand) {
    const card = state.hydrated_card_data_cache?.[id];
    if (
      !card ||
      card.temporary_effects.length ||
      card.defeats.length ||
      card.lockedBy ||
      player.revealed_hand_ids?.includes(id)
    )
      continue;
    const { user_card_instance_id, ...attributes } = card;
    const key = JSON.stringify(attributes);
    if (keys.has(key)) skip.add(id);
    keys.add(key);
  }
  return moves.filter((m) => !skip.has(m.cardId));
}

// Evaluate effects that actually happened, rather than granting static points
// for an ability's description. This only changes which moves get searched.
export function effectPriority(before: GameState, next: GameState, me: string) {
  let captures = 0,
    swing = 0,
    terrain = 0;
  const remaining = new Set<string>();
  const protectedCard = (card: InGameCard) =>
    card.temporary_effects.some(
      (e) => e.type === EffectType.BlockDefeat && e.duration > 0
    );
  for (let y = 0; y < next.board.length; y++)
    for (let x = 0; x < next.board[y].length; x++) {
      const tile = next.board[y][x],
        old = before.board[y][x];
      if (tile.tile_effect?.terrain !== old.tile_effect?.terrain) terrain++;
      const c = tile.card;
      if (!c) continue;
      remaining.add(c.user_card_instance_id);
      const original =
        before.hydrated_card_data_cache?.[c.user_card_instance_id];
      if (!original) continue;
      const sign = c.owner === me ? 1 : -1;
      if (abilityKey(c) && isSilenced(c) && !isSilenced(original))
        swing -= sign * 4;
      if (protectedCard(c) && !protectedCard(original)) swing += sign * 4;
      if (original.owner !== c.owner) captures += c.owner === me ? 1 : -1;
      for (const [side] of sides)
        swing +=
          (c.current_power[side] - original.current_power[side]) *
          (c.owner === me ? 1 : -1);
      if (c.lockedTurns > original.lockedTurns)
        swing += c.owner === me ? -1 : 1;
    }
  for (const row of before.board)
    for (const { card } of row) {
      if (card && !remaining.has(card.user_card_instance_id))
        swing += card.owner === me ? -4 : 4;
    }
  for (const player of [before.player1, before.player2]) {
    for (const id of getPlayer(next, player.user_id).hand) {
      if (!player.hand.includes(id)) continue;
      const now = next.hydrated_card_data_cache?.[id],
        prior = before.hydrated_card_data_cache?.[id];
      if (!now || !prior) continue;
      for (const [side] of sides)
        swing +=
          (now.current_power[side] - prior.current_power[side]) *
          (player.user_id === me ? 1 : -1);
    }
  }
  const fresh = (next.faults ?? []).filter(
    (e) => !before.faults?.some((f) => edgeKey(f) === edgeKey(e))
  );
  return (
    4 * captures + swing / 4 + terrain / 2 + scoreFaultLine(next, fresh, me)
  );
}

export function shortlist(
  state: GameState,
  me: string,
  ranked: Candidate[],
  width: number,
  tactics: boolean,
  abilities: boolean
) {
  if (ranked.length <= width || (!tactics && !abilities))
    return ranked.slice(0, width);
  const selected = new Set(ranked.slice(0, width));
  if (tactics) {
    const represented = new Set([...selected].map((c) => c.move.cardId));
    for (const c of ranked) {
      if (!represented.has(c.move.cardId)) {
        selected.add(c);
        represented.add(c.move.cardId);
      }
    }
    // Preserve the best capture and a setup that offers a recapture
    // even when the network favors another placement for the same card.
    let bestCapture = 0,
      bestSetup = 0,
      capture: Candidate | undefined,
      setup: Candidate | undefined;
    for (const c of ranked) {
      const gain = capturePriority(state, c.move, me);
      if (gain > bestCapture) {
        bestCapture = gain;
        capture = c;
      }
      const { x, y } = c.move.position;
      const cell = c.next.board[y][x];
      if (cell.card?.owner !== me) continue;
      for (const [side, opposite, dx, dy] of sides) {
        const tile = c.next.board[y + dy]?.[x + dx];
        if (
          !tile ||
          !isPlayableEmptyCell(tile) ||
          isEdgeFaulted(c.next, c.move.position, side)
        )
          continue;
        const exposed = cell.card.current_power[side];
        // A reply can flip this card. Can another card in our hand
        // take the attacker's square from an adjacent empty square?
        const enemy = getPlayer(c.next, c.next.current_player_id);
        if (
          enemy.user_id === me ||
          !enemy.hand.some(
            (id) =>
              (c.next.hydrated_card_data_cache?.[id]?.current_power[opposite] ??
                0) > exposed
          )
        )
          continue;
        const pos = { x: x + dx, y: y + dy };
        for (const [out, back, ax, ay] of sides) {
          const from = c.next.board[pos.y + ay]?.[pos.x + ax];
          if (
            !from ||
            !isPlayableEmptyCell(from) ||
            isEdgeFaulted(c.next, pos, out)
          )
            continue;
          const strength = Math.max(
            0,
            ...getPlayer(c.next, me).hand.map(
              (id) =>
                c.next.hydrated_card_data_cache?.[id]?.current_power[back] ?? 0
            )
          );
          if (
            strength > bestSetup &&
            enemy.hand.every(
              (id) =>
                (c.next.hydrated_card_data_cache?.[id]?.current_power[out] ??
                  10) < strength
            )
          ) {
            bestSetup = strength;
            setup = c;
          }
        }
      }
    }
    if (capture) selected.add(capture);
    if (setup) selected.add(setup);
  }
  if (abilities) {
    const effects = ranked
      .filter((c) =>
        abilityKey(state.hydrated_card_data_cache?.[c.move.cardId])
      )
      .map((c) => ({ c, priority: effectPriority(state, c.next, me) }))
      .filter((e) => e.priority > 0)
      .sort((a, b) => b.priority - a.priority);
    for (const { c } of effects.slice(0, 2)) selected.add(c);
  }
  return [...selected];
}
