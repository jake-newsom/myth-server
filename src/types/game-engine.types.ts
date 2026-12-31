import type { AbilityTarget } from "./game.types";
import { BoardCell, BoardPosition, GameState, InGameCard } from "./game.types";
import { PowerValues, TriggerMoment } from "./card.types";
/**
 * Game Engine specific type definitions
 * Consolidated from game-engine directory files
 */

export const COMBAT_TYPES = {
  STANDARD: "STANDARD",
  SPECIAL: "SPECIAL",
} as const;

// Game Events
export const EVENT_TYPES = {
  GAME_START: "GAME_START",
  TURN_START: "TURN_START",
  CARD_DRAWN: "CARD_DRAWN",
  CARD_DISCARDED: "CARD_DISCARDED",
  CARD_PLACED: "CARD_PLACED",
  ABILITY_TRIGGERED: "ABILITY_TRIGGERED",
  CARD_POWER_CHANGED: "CARD_POWER_CHANGED",
  CARD_FLIPPED: "CARD_FLIPPED",
  CARD_DEFENDED: "CARD_DEFENDED",
  TILE_STATE_CHANGED: "TILE_STATE_CHANGED",
  CARD_STATE_CHANGED: "CARD_STATE_CHANGED",
  SCORE_UPDATED: "SCORE_UPDATED",
  TURN_END: "TURN_END",
  GAME_OVER: "GAME_OVER",
  ERROR_MESSAGE: "ERROR_MESSAGE",
  STATUS_EFFECT_APPLIED: "STATUS_EFFECT_APPLIED",
  STATUS_EFFECT_REMOVED: "STATUS_EFFECT_REMOVED",
  CARD_MOVED: "CARD_MOVED",
  /** A push/pull hit a blocked tile and did not move (presentation only). */
  CARD_MOVE_BLOCKED: "CARD_MOVE_BLOCKED",
  /**
   * Maelstrom round end: whole 2x2 quadrants turned counter-clockwise (cards +
   * tiles). New type — older clients skip it and snap to the reconciled board.
   */
  BOARD_QUADRANT_ROTATED: "BOARD_QUADRANT_ROTATED",
  /** Fault lines opened / closed / newly telegraphed. New type — older clients skip it. */
  BOARD_FAULTS_CHANGED: "BOARD_FAULTS_CHANGED",
  GAMBIT_ROLLED: "GAMBIT_ROLLED",
  /** A capture that would have won was cancelled by a fault (presentation only). */
  COMBAT_BLOCKED_BY_FAULT: "COMBAT_BLOCKED_BY_FAULT",
  CARD_REMOVED_FROM_BOARD: "CARD_REMOVED_FROM_BOARD",
  CARD_REMOVED_FROM_HAND: "CARD_REMOVED_FROM_HAND",
  FORCED_PASS: "FORCED_PASS",
} as const;

export type GameEventType = (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES];

export interface BaseGameEvent {
  /** Public board card that produced this event. Never identifies a hidden hand source. */
  vfxSourceId?: string;
  /** Scene wait on the first public outcome of a cast. */
  vfxSceneMs?: number;
  type: string;
  eventId: string;
  timestamp: number;
  delayAfterMs?: number;
  sourcePlayerId?: string;
  animation?: string;
  /** Asset filename/path to play when the client processes this event,
   *  stamped from the triggering ability's sound_effect (see triggerAbilities). */
  soundEffect?: string;
  position?: BoardPosition;
}

export interface CardEvent extends BaseGameEvent {
  cardId: string;
  position?: BoardPosition;
  /**
   * Edge-combat detail for presentation (directional clash VFX). Only set on
   * CARD_FLIPPED / CARD_DEFENDED produced by standard adjacency combat
   * (resolveCombat) — never on ability (SPECIAL) flips or destroys. Additive:
   * older clients ignore it.
   */
  clash?: ClashInfo;
}

export type ClashOutcome = "win" | "lose" | "tie" | "prevented";

export interface ClashInfo {
  attacker: BoardPosition;
  attackerSide: keyof PowerValues;
  defenderSide: keyof PowerValues;
  attackerPower: number;
  defenderPower: number;
  outcome: ClashOutcome;
}

export interface CardPlacedEvent extends CardEvent {
  originalOwner: string;
  position: BoardPosition;
  /**
   * The card's power at the moment it lands: base + enhancements + any
   * temporary effects it already carried from hand (e.g. Sacred Spring).
   * Excludes everything that happens later in the same batch (OnPlace
   * abilities, combat, round-end debuffs).
   *
   * The client must render THIS on arrival rather than the card's end-of-batch
   * power, otherwise later modifiers appear to have applied before their own
   * events animate — e.g. a card that lands at 14 and is later debuffed to 12
   * would show 12 while flipping a 13, which reads as impossible.
   */
  powerOnPlace?: PowerValues;
}

/**
 * A card changed tiles (pushed, pulled or self-moved). Emitted by
 * pushCardAway / pullCardsIn / moveCardToPosition; `position` is left unset
 * because a move has two of them, so read fromPosition/toPosition.
 */
export interface CardMovedEvent extends CardEvent {
  swapCardId?: string;
  fromPosition: BoardPosition;
  toPosition: BoardPosition;
}

export interface BoardQuadrantRotatedEvent extends BaseGameEvent {
  type: typeof EVENT_TYPES.BOARD_QUADRANT_ROTATED;
  /** Quadrant indices (0=TL 1=TR 2=BL 3=BR) that rotated, all at once. */
  quadrants: number[];
  /** Every cell that moved (with or without a card), for the animation. */
  cells: { fromPosition: BoardPosition; toPosition: BoardPosition; cardId: string | null }[];
}

export interface BoardFaultsChangedEvent extends BaseGameEvent {
  type: typeof EVENT_TYPES.BOARD_FAULTS_CHANGED;
  opened: import("./battleMechanic.types").FaultEdge[];
  closed: import("./battleMechanic.types").FaultEdgeRef[];
  /** Edges that rupture at the next round end (fault_lines only). */
  telegraphed: import("./battleMechanic.types").FaultEdgeRef[];
  /** Full active list after the change, so a client can just replace its copy. */
  faults: import("./battleMechanic.types").FaultEdge[];
}

export interface CombatBlockedByFaultEvent extends BaseGameEvent {
  type: typeof EVENT_TYPES.COMBAT_BLOCKED_BY_FAULT;
  attacker: BoardPosition;
  defender: BoardPosition;
  side: keyof PowerValues;
}

/**
 * A push or pull aimed a card at a blocked tile (e.g. Heimdall's ward) and the
 * card stayed put. Purely presentational: the board is unchanged. New event
 * type — older clients have no handler for it and skip it.
 */
export interface CardMoveBlockedEvent extends CardEvent {
  fromPosition: BoardPosition;
  blockedPosition: BoardPosition;
}

export interface TileEvent extends BaseGameEvent {
  position: BoardPosition;
  tile: Pick<BoardCell, "tile_enabled" | "tile_effect">;
}

/**
 * Loki's Trickster's Gambit, ahead of the captures it makes (possibly none).
 * Display only: lets the client throw one flame per roll, so misses are seen.
 * Clients that don't know the type skip it.
 */
export interface GambitRolledEvent extends BaseGameEvent {
  type: typeof EVENT_TYPES.GAMBIT_ROLLED;
  /** Loki. */
  cardId: string;
  position: BoardPosition;
  /** One per TRICKSTER he counted, himself included. */
  rolls: number;
}

export interface CardPowerChangedEvent extends CardEvent {
  type: typeof EVENT_TYPES.CARD_POWER_CHANGED;
  powerDelta: number;      // e.g., +2 or -3 (largest-magnitude side; legacy scalar)
  /**
   * Signed per-side delta for this change, e.g. {top:1,right:1,bottom:1,left:1}
   * or {left:-3}. Optional/additive: when present the client renders a caret per
   * changed side (and an "all" glyph when every side is equal) and can tick the
   * card's displayed power through this intermediate value. Omitted by emitters
   * that only know a scalar total (buff-removed/cleanse), where the client falls
   * back to `powerDelta`.
   */
  powerBySide?: Partial<PowerValues>;
  /**
   * True when this power change is a negative/temporary effect (a debuff, curse
   * or other penalty) applied to the card. Additive and purely informational to
   * clients; the engine uses it to detect "a card was debuffed" for the Japanese
   * deck passive without every emitter having to call a trigger explicitly.
   * Not set when the target was immune (no effect was actually applied).
   */
  isNegativeEffect?: boolean;
  effectName?: string;     // e.g., "Blessing of Amaterasu"
  position: BoardPosition; // Required for power change events
  /**
   * When true, stampAbilityMetadata must NOT overwrite `effectName` with the
   * triggering ability's DB name. Set on events that are side effects of an
   * ability (e.g. a tile-effect transfer during a card MOVE) rather than the
   * power change the ability semantically authored — otherwise a water-tile
   * "+1" picked up while Nightmarcher moves gets mislabeled "Dread Aura".
   */
  preserveEffectName?: boolean;
}

export type CombatContext = TriggerContext & {
  combatType: (typeof COMBAT_TYPES)[keyof typeof COMBAT_TYPES];
};

export type CombatResolverResult = {
  preventDefeat: boolean;
  events?: BaseGameEvent[];
  // VFX label to play on the DEFENDED card's tile (the CARD_DEFENDED event).
  // Lets an ally-protector (e.g. Harbor Guardian) show its own shield on the
  // card it saved, separate from any power-change floater on the protector.
  defendAnimation?: string;
};

export type CombatResolverMethod = (
  context: CombatContext
) => CombatResolverResult;
export type CombatResolverMap = Record<string, CombatResolverMethod>;

export type AbilityMethod = (context: TriggerContext) => BaseGameEvent[];
export type AbilityMap = Record<string, AbilityMethod>;

// Game Status Enum
export enum GameStatus {
  PENDING = "pending",
  ACTIVE = "active",
  COMPLETED = "completed",
  ABORTED = "aborted",
  REWARDED = "rewarded",
  MULLIGAN = "mulligan",
}

export type TriggerContext = {
  state: GameState;
  triggerCard: InGameCard;
  triggerMoment: TriggerMoment;
  originalTriggerCard?: InGameCard;
  flippedCard?: InGameCard;
  flippedBy?: InGameCard;
  flippedCardId?: string;
  flippedByCardId?: string;
  // Owner of `flippedCard` captured BEFORE the flip switches ownership.
  // Flip-reaction abilities (AnyOnFlip/AnyOnFlipped) must identify the
  // *defeated* card's original owner without depending on when the trigger
  // runs relative to the `target.owner = ...` mutation in flipCard. Read this
  // instead of the mutable `flippedCard.owner`.
  defeatedOriginalOwner?: string;
  /**
   * The terrain-carrying TILE_STATE_CHANGED events that caused an OnTerrain
   * trigger, in the order they were emitted. One entry per tile changed, so a
   * handler can count them (Ragnarok fills many tiles in a single OnPlace) and
   * filter by `tile.tile_effect.terrain`. Only set for OnTerrain and its
   * Any/Hand variants.
   */
  terrainEvents?: TileEvent[];
  /**
   * The CARD_MOVED events that caused an OnMove trigger, in emission order.
   * One entry per card that changed tiles, so a handler can react to each move
   * (a single push can relocate several cards) and read where each one landed.
   * Only set for OnMove and its Any/Hand variants.
   */
  moveEvents?: CardMovedEvent[];
  position: BoardPosition;
  // Player-chosen target board position for targeted OnPlace abilities.
  // Undefined for AI/timeout plays — those abilities self-select a target.
  targetPosition?: AbilityTarget;
};

// Utility Functions
export function batchEvents(
  events: BaseGameEvent[],
  delay: number
): BaseGameEvent[] {
  if (events.length > 0) {
    events[events.length - 1].delayAfterMs = delay;
  }
  return events;
}
