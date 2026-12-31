import type { GameState } from "../types/game.types";
import type { InGameCard } from "../types/card.types";
import { EVENT_TYPES as E, type BaseGameEvent, type CardPowerChangedEvent } from "../types/game-engine.types";
import { simulationContext } from "./simulation.context";

// A handler check can fail its own condition or roll. Only count visible
// outcomes; a no-event check is not proof that a passive had no value.
export type AbilityMetrics = {
  ability: string;
  trigger: string;
  checks: number;
  effects: number;
  flips: number;
  saves: number;
  draws: number;
  gain: number;
  loss: number;
  rolls: number;
  turnSum: number;
  stolen: number;
};
export type AbilityLog = Record<string, AbilityMetrics[]>;

// Cascading triggers return the inner handler's events to the outer one.
// Attribute each event once, to the innermost handler that emitted it.
const seen = new WeakSet<BaseGameEvent>();
export function recordAbility(
  state: GameState, source: InGameCard, trigger: string,
  events: BaseGameEvent[], prevented = false,
) {
  if (simulationContext.isInSimulation() || !state.ability_log) return;
  const ability = source.base_card_data.special_ability?.id;
  if (!ability) return;
  const rows = state.ability_log[source.user_card_instance_id] ??= [];
  let row = rows.find(r => r.ability === ability && r.trigger === trigger);
  if (!row) {
    row = { ability, trigger, checks: 0, effects: 0, flips: 0, saves: 0,
      draws: 0, gain: 0, loss: 0, rolls: 0, turnSum: 0, stolen: 0 };
    rows.push(row);
  }
  row.checks++;
  if (source.original_owner && source.owner !== source.original_owner) row.stolen++;
  if (prevented) row.saves++;
  let effect = prevented;
  for (const e of events) {
    if (seen.has(e)) continue;
    seen.add(e);
    switch (e.type) {
      case E.GAMBIT_ROLLED:
        row.rolls += (e as BaseGameEvent & { rolls: number }).rolls;
        continue;
      case E.CARD_FLIPPED: row.flips++; break;
      case E.CARD_DRAWN: row.draws++; break;
      case E.CARD_POWER_CHANGED: {
        const power = e as CardPowerChangedEvent;
        const changes = power.powerBySide ? Object.values(power.powerBySide) : [power.powerDelta];
        if (!changes.some(Boolean)) continue;
        for (const d of changes) {
          if (d > 0) row.gain += d;
          if (d < 0) row.loss -= d;
        }
        break;
      }
      case E.CARD_MOVED: case E.CARD_STATE_CHANGED: case E.TILE_STATE_CHANGED:
      case E.STATUS_EFFECT_APPLIED: case E.STATUS_EFFECT_REMOVED: case E.CARD_DISCARDED:
      case E.CARD_REMOVED_FROM_BOARD: case E.CARD_REMOVED_FROM_HAND: break;
      default: continue;
    }
    effect = true;
  }
  if (effect) {
    row.effects++;
    row.turnSum += state.turn_number;
  }
}
