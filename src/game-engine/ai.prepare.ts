import { GameState } from "../types/game.types";
import { GameLogic } from "./game.logic";
import logger from "../utils/logger";

// A sampled hand may contain any unseen card. Hydrate missing cards together
// per owner before entering the worker, without expanding the stored game.
export async function prepareSearchState(state: GameState): Promise<GameState> {
  const cache = { ...state.hydrated_card_data_cache };
  const players = [state.player1, state.player2];
  await Promise.all(
    players.map(async (player) => {
      const ids = [...player.hand, ...player.deck].filter(
        (id) => !!id && !cache[id]
      );
      if (!ids.length) return;
      try {
        const cards = await GameLogic.hydrateCardInstances(
          ids,
          player.user_id.startsWith("AI_") ? undefined : player.user_id
        );
        for (const [id, card] of cards) cache[id] = card;
      } catch (error) {
        logger.warn("AI search is missing some card data", {
          missing: ids.length,
        });
      }
    })
  );
  return { ...state, hydrated_card_data_cache: cache };
}
