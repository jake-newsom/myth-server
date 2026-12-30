import { DraftValueTable, statTotal, minSide } from "../draft/draftBot";
import { chooseAIMulligan } from "../game.mulligan";
import { createSimGame, SIM_P1 } from "./sim.game";
import { DeckSnapshot } from "./sim.types";

// Screen only. Compare the initial hand and later draw prefixes under
// identical rule mulligans. No moves, match results or agent calls are used.
export function screenDeal(
  deck: DeckSnapshot,
  seed: number,
  table: DraftValueTable
) {
  const state = createSimGame(deck, deck, seed);
  const prefixes = [state.player1, state.player2].map((player) => {
    const discarded = chooseAIMulligan(state, player.user_id);
    const kept = player.hand.filter((id) => !discarded.includes(id));
    const values = [...kept, ...player.deck, ...discarded].map((id) => {
      const card = state.hydrated_card_data_cache![id];
      const { fallback: f } = table;
      return (
        table.values[card.base_card_data.name.toLowerCase()] ??
        f.intercept +
          f.perStat * statTotal(card.current_power) +
          f.perMinSide * minSide(card.current_power)
      );
    });
    return [5, 8, 12].map((n) => values.slice(0, n).reduce((a, b) => a + b, 0));
  });
  const gaps = prefixes[0].map((x, i) => Math.abs(x - prefixes[1][i]));
  return {
    seed,
    p1Starts: state.current_player_id === SIM_P1,
    gaps,
    gap: Math.max(...gaps),
  };
}

export function selectScreenDeal(
  deck: DeckSnapshot,
  baseSeed: number,
  pair: number,
  table: DraftValueTable
) {
  const options = Array.from({ length: 24 }, (_, i) =>
    screenDeal(deck, baseSeed * 100003 + pair + 6 * i, table)
  );
  const balanced = options.filter((d) => d.p1Starts === (pair % 2 === 0));
  return (balanced.length ? balanced : options).sort(
    (a, b) => a.gap - b.gap
  )[0];
}
