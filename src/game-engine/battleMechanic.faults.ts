import { v4 as uuidv4 } from "uuid";
import { FaultEdge, FaultEdgeRef } from "../types/battleMechanic.types";
import { BoardPosition, GameState } from "../types/game.types";
import { PowerValues } from "../types/card.types";
import {
  BaseGameEvent,
  BoardFaultsChangedEvent,
  EVENT_TYPES,
} from "../types/game-engine.types";
import { randomFloat } from "./simulation.rng";

/**
 * FAULTS (Namazu saga): a crack on the edge between two adjacent tiles. Standard
 * combat cannot cross it; abilities ignore it. A fault belongs to the board
 * edge, never to a card, so moves/rotations/defeats leave it in place.
 *
 * Lifetime (decided 2026-11-24):
 * - "mechanic" faults (the fault_lines saga mechanic) are PERMANENT: once a
 *   seam ruptures it stays open for the rest of the battle. Their
 *   expires_turn is still written (schema) but never read.
 * - "card" faults (Namazu's Earthshaker) close in endTurn once turn_number
 *   (after the increment) reaches expires_turn. Opening on turn T with
 *   expires_turn = T + FAULT_LIFETIME_TURNS keeps it open through T+1 and T+2.
 * A permanent fault never downgrades to a timed one; a mechanic rupture on a
 * timed card fault makes it permanent.
 */
export const FAULT_LIFETIME_TURNS = 3;

const SIDE_OFFSETS: Record<keyof PowerValues, { dx: number; dy: number }> = {
  top: { dx: 0, dy: -1 },
  right: { dx: 1, dy: 0 },
  bottom: { dx: 0, dy: 1 },
  left: { dx: -1, dy: 0 },
};

function boardSize(state: GameState): { rows: number; cols: number } {
  return { rows: state.board.length, cols: state.board[0]?.length ?? 0 };
}

/** Canonical edge for the side of `from`, or null when that side is the board border. */
export function edgeForSide(
  state: GameState,
  from: BoardPosition,
  side: keyof PowerValues
): FaultEdgeRef | null {
  const { rows, cols } = boardSize(state);
  const { dx, dy } = SIDE_OFFSETS[side];
  const nx = from.x + dx;
  const ny = from.y + dy;
  if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) return null;
  if (dx !== 0) return { x: Math.min(from.x, nx), y: from.y, dir: "right" };
  return { x: from.x, y: Math.min(from.y, ny), dir: "down" };
}

export function edgeKey(edge: FaultEdgeRef): string {
  return `${edge.x},${edge.y},${edge.dir}`;
}

/** Single source of truth for "can standard combat cross this side?". */
export function isEdgeFaulted(
  state: GameState,
  from: BoardPosition,
  side: keyof PowerValues
): boolean {
  if (!state.faults?.length) return false;
  const edge = edgeForSide(state, from, side);
  if (!edge) return false;
  const key = edgeKey(edge);
  return state.faults.some((fault) => edgeKey(fault) === key);
}

/** All interior edges of the board (24 on 4x4, 12 on 3x3). */
export function interiorEdges(state: GameState): FaultEdgeRef[] {
  const { rows, cols } = boardSize(state);
  const edges: FaultEdgeRef[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (x + 1 < cols) edges.push({ x, y, dir: "right" });
      if (y + 1 < rows) edges.push({ x, y, dir: "down" });
    }
  }
  return edges;
}

/** The (up to two) tiles an edge touches. */
function edgeTiles(edge: FaultEdgeRef): BoardPosition[] {
  return [
    { x: edge.x, y: edge.y },
    edge.dir === "right" ? { x: edge.x + 1, y: edge.y } : { x: edge.x, y: edge.y + 1 },
  ];
}

/** True when every interior edge of `tile` is in `faulted`. */
function isSealed(state: GameState, tile: BoardPosition, faulted: Set<string>): boolean {
  const sides: (keyof PowerValues)[] = ["top", "right", "bottom", "left"];
  const edges = sides
    .map((side) => edgeForSide(state, tile, side))
    .filter((edge): edge is FaultEdgeRef => edge !== null);
  return edges.length > 0 && edges.every((edge) => faulted.has(edgeKey(edge)));
}

/**
 * Pick `count` edges to telegraph. Rules (docs/SAGA-NAMAZU.md):
 * - interior edges only;
 * - never fully seal a tile (counting faults already open);
 * - edges touching an occupied tile weigh 2, others 1;
 * - already-faulted edges are skipped while fresh ones remain.
 * Uses the seeded simulation rng so AI lookahead and sims stay deterministic.
 */
export function pickTelegraphEdges(state: GameState, count: number): FaultEdgeRef[] {
  const faulted = new Set((state.faults ?? []).map(edgeKey));
  const all = interiorEdges(state);
  const fresh = all.filter((edge) => !faulted.has(edgeKey(edge)));
  // Mechanic faults are permanent, so re-picking one is a no-op. When every
  // edge is taken, only timed (card) faults are worth telegraphing: their
  // rupture makes them permanent.
  const timed = all.filter((edge) =>
    (state.faults ?? []).some((f) => f.source === "card" && edgeKey(f) === edgeKey(edge))
  );
  let pool = fresh.length ? fresh : timed;
  const picked: FaultEdgeRef[] = [];

  while (picked.length < count && pool.length) {
    // Drop edges whose rupture would seal a tile given everything picked so far.
    pool = pool.filter((edge) => {
      const next = new Set(faulted);
      next.add(edgeKey(edge));
      return !edgeTiles(edge).some((tile) => isSealed(state, tile, next));
    });
    if (!pool.length) break;

    const weights = pool.map((edge) =>
      edgeTiles(edge).some((tile) => state.board[tile.y]?.[tile.x]?.card) ? 2 : 1
    );
    const total = weights.reduce((sum, w) => sum + w, 0);
    let roll = randomFloat() * total;
    let index = 0;
    while (index < pool.length - 1 && roll >= weights[index]) {
      roll -= weights[index];
      index++;
    }
    const [edge] = pool.splice(index, 1);
    picked.push({ x: edge.x, y: edge.y, dir: edge.dir });
    faulted.add(edgeKey(edge));
  }
  return picked;
}

/**
 * Open (or refresh) faults on `edges`. A refresh only ever extends: an edge
 * already open keeps the later expiry. Returns the edges actually opened or
 * extended.
 */
export function openFaults(
  state: GameState,
  edges: FaultEdgeRef[],
  source: FaultEdge["source"],
  sourceCardId?: string
): FaultEdge[] {
  state.faults ??= [];
  const expires = state.turn_number + FAULT_LIFETIME_TURNS;
  const changed: FaultEdge[] = [];
  for (const edge of edges) {
    const existing = state.faults.find((fault) => edgeKey(fault) === edgeKey(edge));
    if (existing) {
      if (existing.source === "mechanic") continue; // already permanent
      if (source === "mechanic") {
        existing.source = "mechanic";
        existing.source_card_id = undefined;
        existing.expires_turn = Math.max(existing.expires_turn, expires);
        changed.push(existing);
        continue;
      }
      if (existing.expires_turn < expires) {
        existing.expires_turn = expires;
        existing.source = source;
        existing.source_card_id = sourceCardId;
        existing.persisted = undefined;
        changed.push(existing);
      }
      continue;
    }
    const fault: FaultEdge = {
      x: edge.x,
      y: edge.y,
      dir: edge.dir,
      opened_turn: state.turn_number,
      expires_turn: expires,
      source,
      ...(sourceCardId ? { source_card_id: sourceCardId } : {}),
    };
    state.faults.push(fault);
    changed.push(fault);
  }
  return changed;
}

export function faultsChangedEvent(
  state: GameState,
  change: { opened?: FaultEdge[]; closed?: FaultEdgeRef[]; telegraphed?: FaultEdgeRef[] }
): BoardFaultsChangedEvent {
  return {
    type: EVENT_TYPES.BOARD_FAULTS_CHANGED,
    eventId: uuidv4(),
    timestamp: Date.now(),
    opened: structuredClone(change.opened ?? []),
    closed: (change.closed ?? []).map(({ x, y, dir }) => ({ x, y, dir })),
    telegraphed: structuredClone(change.telegraphed ?? currentTelegraph(state)),
    faults: structuredClone(state.faults ?? []),
  };
}

function currentTelegraph(state: GameState): FaultEdgeRef[] {
  return (state.mechanics ?? []).flatMap((mechanic) => mechanic.telegraphed ?? []);
}

/**
 * Close every timed (card) fault whose timer has run out. Call in endTurn
 * right AFTER turn_number++. Mechanic faults are permanent and never close
 * (the old fault_lines `persist` setting is obsolete and ignored).
 */
export function closeExpiredFaults(state: GameState): BaseGameEvent[] {
  if (!state.faults?.length) return [];
  const closed = state.faults.filter(
    (fault) => fault.source !== "mechanic" && state.turn_number >= fault.expires_turn
  );
  if (!closed.length) return [];
  state.faults = state.faults.filter((fault) => !closed.includes(fault));
  return [faultsChangedEvent(state, { closed })];
}

/**
 * Every interior edge on the line along `side` of `from`, across the whole
 * board (Namazu's Earthshaker). Empty when that side is the border.
 */
export function boardLineEdges(
  state: GameState,
  from: BoardPosition,
  side: keyof PowerValues
): FaultEdgeRef[] {
  const edge = edgeForSide(state, from, side);
  if (!edge) return [];
  const { rows, cols } = boardSize(state);
  const edges: FaultEdgeRef[] = [];
  if (edge.dir === "right") {
    for (let y = 0; y < rows; y++) edges.push({ x: edge.x, y, dir: "right" });
  } else {
    for (let x = 0; x < cols; x++) edges.push({ x, y: edge.y, dir: "down" });
  }
  return edges;
}

/** Fault check by grid offset (for AI scorers whose side labels differ from resolveCombat). */
export function isOffsetFaulted(
  state: GameState,
  from: BoardPosition,
  dx: number,
  dy: number
): boolean {
  if (!state.faults?.length) return false;
  const side: keyof PowerValues =
    dy < 0 ? "top" : dy > 0 ? "bottom" : dx > 0 ? "right" : "left";
  return isEdgeFaulted(state, from, side);
}

const SIDES: (keyof PowerValues)[] = ["top", "right", "bottom", "left"];
const OPPOSITE: Record<keyof PowerValues, keyof PowerValues> = {
  top: "bottom",
  right: "left",
  bottom: "top",
  left: "right",
};

/**
 * Side of `from` that `target` lies on, or null unless `target` is an
 * orthogonally adjacent, on-board tile (Namazu's side picker sends the tile).
 */
export function sideTowards(
  state: GameState,
  from: BoardPosition,
  target: BoardPosition
): keyof PowerValues | null {
  const dx = target.x - from.x;
  const dy = target.y - from.y;
  if (Math.abs(dx) + Math.abs(dy) !== 1) return null;
  const side: keyof PowerValues =
    dy < 0 ? "top" : dy > 0 ? "bottom" : dx > 0 ? "right" : "left";
  return edgeForSide(state, from, side) ? side : null;
}

/** Sides of `from` with board beyond them (corner 2, edge 3, inner 4). */
export function choosableLineSides(state: GameState, from: BoardPosition): (keyof PowerValues)[] {
  return SIDES.filter((side) => edgeForSide(state, from, side) !== null);
}

/**
 * Value of splitting the board along `edges` for `ownerId`:
 * (+1) per enemy attack it blocks against an owner card, (-1) per owner attack
 * it blocks, counting only facing pairs where the attacker would win; an empty
 * tile facing a card across the line counts half (future placements).
 */
export function scoreFaultLine(state: GameState, edges: FaultEdgeRef[], ownerId: string): number {
  let score = 0;
  for (const edge of edges) {
    const [a, b] = edgeTiles(edge);
    const cellA = state.board[a.y]?.[a.x];
    const cellB = state.board[b.y]?.[b.x];
    const sideA: keyof PowerValues = edge.dir === "right" ? "right" : "bottom";
    const sideB = OPPOSITE[sideA];
    const cardA = cellA?.card ?? null;
    const cardB = cellB?.card ?? null;

    if (cardA && cardB) {
      if (cardA.owner === cardB.owner) continue;
      const powerA = cardA.current_power[sideA];
      const powerB = cardB.current_power[sideB];
      const value = (attacker: typeof cardA) => (attacker.owner === ownerId ? -1 : 1);
      if (powerA > powerB) score += value(cardA);
      if (powerB > powerA) score += value(cardB);
      continue;
    }

    const lone = cardA ?? cardB;
    const emptyCell = cardA ? cellB : cellA;
    if (!lone || !emptyCell?.tile_enabled) continue;
    // An enemy could land on the empty side and attack our card (blocked: good);
    // we could land there and attack their card (blocked: bad).
    score += lone.owner === ownerId ? 0.5 : -0.5;
  }
  return score;
}

/**
 * Default Earthshaker line (AI / timeout / no target): best scoreFaultLine,
 * tie broken by Namazu's weakest side (so an empty-board opening splits under
 * its weak 4).
 */
export function pickEarthshakerSide(
  state: GameState,
  from: BoardPosition,
  ownerId: string
): keyof PowerValues | null {
  const card = state.board[from.y]?.[from.x]?.card;
  let best: { side: keyof PowerValues; score: number; power: number } | null = null;
  for (const side of choosableLineSides(state, from)) {
    const score = scoreFaultLine(state, boardLineEdges(state, from, side), ownerId);
    const power = card?.current_power[side] ?? 0;
    if (
      !best ||
      score > best.score ||
      (score === best.score && power < best.power)
    ) {
      best = { side, score, power };
    }
  }
  return best?.side ?? null;
}
