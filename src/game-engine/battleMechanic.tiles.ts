import { v4 as uuidv4 } from "uuid";
import {
  BaseGameEvent,
  BoardQuadrantRotatedEvent,
  CardMovedEvent,
  EVENT_TYPES,
  TileEvent,
} from "../types/game-engine.types";
import { GameState, TileStatus } from "../types/game.types";
import { randomInt } from "./simulation.rng";

function randomEmptyTile(
  board: GameState["board"]
): { x: number; y: number } | null {
  const empty: { x: number; y: number }[] = [];
  for (let y = 0; y < board.length; y++) {
    for (let x = 0; x < board[y].length; x++) {
      const cell = board[y][x];
      if (cell.tile_enabled && !cell.card) {
        empty.push({ x, y });
      }
    }
  }
  if (empty.length === 0) return null;
  return empty[randomInt(empty.length)];
}

export function destroyRandomEmptyTile(
  state: GameState,
  animationLabel = "worlds_end"
): { state: GameState; events: BaseGameEvent[] } {
  const pos = randomEmptyTile(state.board);
  if (!pos) return { state, events: [] };

  const cell = state.board[pos.y][pos.x];
  cell.tile_enabled = false;
  cell.tile_effect = {
    status: TileStatus.Blocked,
    turns_left: 9999,
    animation_label: animationLabel,
  };
  cell.card = null;

  const event: TileEvent = {
    type: EVENT_TYPES.TILE_STATE_CHANGED,
    eventId: uuidv4(),
    timestamp: Date.now(),
    position: pos,
    tile: {
      tile_enabled: false,
      tile_effect: cell.tile_effect,
    },
    animation: animationLabel,
  };

  return { state, events: [event] };
}

export function applyPreDestroyedTiles(
  state: GameState,
  count: number
): { state: GameState; events: BaseGameEvent[] } {
  const events: BaseGameEvent[] = [];
  let current = state;
  for (let i = 0; i < count; i++) {
    // Use worlds_end so pre-blocked saga tiles render with the same
    // visual pipeline as in-battle World's End tile destruction.
    const result = destroyRandomEmptyTile(current, "worlds_end");
    current = result.state;
    events.push(...result.events);
  }
  return { state: current, events };
}


/** Quadrant index (0=TL 1=TR 2=BL 3=BR) -> top-left cell of that 2x2 block. */
export function quadrantOrigin(quadrant: number): { x: number; y: number } {
  return { x: (quadrant % 2) * 2, y: Math.floor(quadrant / 2) * 2 };
}

/** The 2x2 quadrant (4x4 board) containing a position. */
export function quadrantOf(pos: { x: number; y: number }): number {
  return (pos.y >= 2 ? 2 : 0) + (pos.x >= 2 ? 1 : 0);
}

/**
 * Rotate 2x2 quadrants of a 4x4 board one step counter-clockwise, carrying
 * the whole BoardCell (card, tile_effect, mechanic_effect, tile_enabled), so a
 * card keeps the tile it stands on. No combat and no tile-effect re-application.
 *
 *   [A][B]      [B][D]
 *   [C][D]  ->  [A][C]
 *
 * Returns one BOARD_QUADRANT_ROTATED event (none if the board isn't 4x4).
 * No per-card CARD_MOVED is emitted: clients apply those one at a time, which
 * would clobber cards in a 4-cycle. triggerMoveAbilities expands the rotation
 * event via movesFromRotation so OnMove abilities still fire.
 */
export function rotateQuadrants(
  state: GameState,
  quadrants: number[]
): { events: BaseGameEvent[] } {
  const board = state.board;
  const unique = [...new Set(quadrants)].filter((q) => q >= 0 && q <= 3).sort();
  if (board.length !== 4 || board.some((row) => row.length !== 4) || unique.length === 0) {
    return { events: [] };
  }

  const cells: BoardQuadrantRotatedEvent["cells"] = [];
  for (const q of unique) {
    const o = quadrantOrigin(q);
    // CCW cycle: TL -> BL -> BR -> TR -> TL
    const ring = [
      { x: o.x, y: o.y },
      { x: o.x, y: o.y + 1 },
      { x: o.x + 1, y: o.y + 1 },
      { x: o.x + 1, y: o.y },
    ];
    const before = ring.map((p) => board[p.y][p.x]);
    ring.forEach((from, i) => {
      const to = ring[(i + 1) % ring.length];
      const cell = before[i];
      board[to.y][to.x] = cell;
      const cardId = cell.card?.user_card_instance_id ?? null;
      cells.push({ fromPosition: from, toPosition: to, cardId });
    });
  }

  const event: BoardQuadrantRotatedEvent = {
    type: EVENT_TYPES.BOARD_QUADRANT_ROTATED,
    eventId: uuidv4(),
    timestamp: Date.now(),
    quadrants: unique,
    cells,
  };
  return { events: [event] };
}

/** CARD_MOVED-shaped records for the cards a rotation carried (server-only). */
export function movesFromRotation(event: BoardQuadrantRotatedEvent): CardMovedEvent[] {
  return event.cells
    .filter((cell) => cell.cardId)
    .map((cell) => ({
      type: EVENT_TYPES.CARD_MOVED,
      eventId: `${event.eventId}:${cell.cardId}`,
      timestamp: event.timestamp,
      cardId: cell.cardId!,
      fromPosition: cell.fromPosition,
      toPosition: cell.toPosition,
      animation: "maelstrom",
    }) as CardMovedEvent);
}
