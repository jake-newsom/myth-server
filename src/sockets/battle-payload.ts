import type { GameState } from "../types/game.types";
import type { BaseGameEvent } from "../types/game-engine.types";
import { sanitizeGameStateForPlayer } from "../utils/sanitize";
import { battleExtras } from "../game-engine/battle-vfx";

// Build once per connection, including when two connections share a seat.
// A private choice must suppress the entire packet for everyone else.
export function battlePayload(
  state: GameState,
  payload: Record<string, unknown>,
  data: { user_id?: string; vfxV1?: boolean } | undefined,
  chooserId?: string
) {
  const viewerId = data?.user_id ?? "";
  if (chooserId !== undefined && viewerId !== chooserId) return;
  const gameState = sanitizeGameStateForPlayer(state, viewerId);
  return {
    gameState,
    ...payload,
    ...battleExtras(
      payload.events as BaseGameEvent[] | undefined,
      gameState,
      viewerId,
      data?.vfxV1 === true
    ),
  };
}
