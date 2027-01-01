import { recordAbility } from "./abilityMetrics";
import { invokeAbility, recordClash } from "./battle-vfx";
import { refreshMechanicTilePower } from "./battleMechanic.power";
import {
  GameState,
  BoardPosition,
  BoardCell,
  TileEffect,
  TileTerrain,
  TileStatus,
} from "../types/game.types";
import {
  EffectType,
  InGameCard,
  PowerValues,
  TriggerMoment,
} from "../types/card.types";
import { GameStatus, GameLogic } from "./game.logic";
import * as _ from "lodash";
import { abilities, combatResolvers } from "./abilities";
import { simulationContext } from "./simulation.context";
import {
  BaseGameEvent,
  CardEvent,
  CardPowerChangedEvent,
  CardMovedEvent,
  BoardQuadrantRotatedEvent,
  TileEvent,
  EVENT_TYPES,
  TriggerContext,
  COMBAT_TYPES,
  ClashInfo,
} from "../types/game-engine.types";
import { movesFromRotation } from "./battleMechanic.tiles";
import { isEdgeFaulted } from "./battleMechanic.faults";
import { emitAchievementEvent, emitDailyTaskEvent } from "./achievement.events";

// Helper function to safely check if an ability has a specific trigger
function hasTrigger(ability: any, trigger: TriggerMoment): boolean {
  if (!ability) return false;

  if (!ability.triggerMoments) return false;

  // Handle PostgreSQL array format or ensure it's a JavaScript array
  let triggerMoments = ability.triggerMoments;

  // If it's a string that looks like a PostgreSQL array, parse it
  if (typeof triggerMoments === "string") {
    if (triggerMoments.startsWith("{") && triggerMoments.endsWith("}")) {
      // PostgreSQL array format: {OnPlace,OnTurnStart} or {OnPlace, OnTurnStart}
      triggerMoments = triggerMoments
        .slice(1, -1)
        .split(",")
        .map((t) => t.trim()) // Remove spaces around trigger names
        .filter((t) => t.length > 0);
    } else {
      // Single string value, convert to array
      triggerMoments = [triggerMoments];
    }
  }

  if (!Array.isArray(triggerMoments)) return false;

  return triggerMoments.includes(trigger);
}

function getAbilityId(ability?: { id?: string; ability_id?: string }): string | null {
  if (!ability) return null;
  if (typeof ability.id === "string" && ability.id.trim().length > 0) {
    return ability.id.trim();
  }
  if (
    typeof ability.ability_id === "string" &&
    ability.ability_id.trim().length > 0
  ) {
    return ability.ability_id.trim();
  }
  return null;
}

function getAbilityHandler(ability?: { id?: string; ability_id?: string }) {
  const abilityId = getAbilityId(ability);
  return abilityId ? abilities[abilityId] : undefined;
}

function getCombatResolver(ability?: { id?: string; ability_id?: string }) {
  const abilityId = getAbilityId(ability);
  return abilityId ? combatResolvers[abilityId] : undefined;
}
import { v4 as uuidv4 } from "uuid";
import {
  getPositionOfCardById,
  getCardTotalPower,
  updateCurrentPower,
  transferTileEffectToCard,
  getCardsByCondition,
  isSilenced,
  isProtectionSuppressed,
} from "./ability.utils";
import { batchEvents, EFFECT_BEAT_MS } from "./game-events";

/**
 * Gap (ms) after a CARD_FLIPPED (attack) before its flip-consequence power
 * changes animate, so the attack lands as its own beat and the resulting
 * buffs/debuffs read as a distinct follow-up rather than colliding with it.
 */
const FLIP_TO_CONSEQUENCE_BEAT_MS = EFFECT_BEAT_MS;

/** Default trailing gap (ms) closing a triggerAbilities batch. */
const ABILITY_BATCH_DELAY_MS = 100;

/**
 * Longer trailing gap (ms) for OnPlace-family triggers. A card's placement
 * buff (e.g. Shore Fury) is often the last placement event before combat /
 * turn-end events rush past; without this hold it flashes for ~100ms and the
 * player can't read it. Applies to OnPlace and its Any/Hand/Board variants.
 */
const ONPLACE_BATCH_DELAY_MS = 250;

/** Trailing delay to close an ability batch for a given trigger moment. */
function abilityBatchDelay(trigger: TriggerMoment): number {
  return trigger === TriggerMoment.OnPlace ||
    trigger === TriggerMoment.AnyOnPlace ||
    trigger === TriggerMoment.HandOnPlace ||
    trigger === TriggerMoment.BoardOnPlace
    ? ONPLACE_BATCH_DELAY_MS
    : ABILITY_BATCH_DELAY_MS;
}

/**
 * Before a CARD_DEFENDED is emitted, give the placed card's most recent
 * power-reducing event in this combat a full beat, so a client that ticks
 * power per-event shows the drop before the defend animation. Scans `events`
 * from the end for the latest CARD_POWER_CHANGED on `placedCardId` with a
 * negative delta and bumps its delayAfterMs (never shrinking). No-op if none.
 * Exported for unit testing.
 */
export function holdPlacedCardDebuffBeforeDefend(
  events: BaseGameEvent[],
  placedCardId: string
): void {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type !== EVENT_TYPES.CARD_POWER_CHANGED) continue;
    const pc = e as CardPowerChangedEvent;
    if (pc.cardId !== placedCardId) continue;

    const bySide = pc.powerBySide;
    const reduces = bySide
      ? Object.values(bySide).some((v) => (v ?? 0) < 0)
      : (pc.powerDelta ?? 0) < 0;
    if (!reduces) return; // most recent change to the placed card wasn't a debuff

    e.delayAfterMs = Math.max(e.delayAfterMs ?? 0, EFFECT_BEAT_MS);
    return;
  }
}

/**
 * Creates a new board cell from hydrated card data, transferring tile effects to card if present
 */
export function createBoardCell(
  playedCardData: InGameCard | null,
  playerId: string,
  existingTileEffect?: TileEffect
): { boardCell: BoardCell; tileEffectTransferred: boolean; curseTransferred: boolean } {
  let tileEffectTransferred = false;
  let curseTransferred = false;

  const card: InGameCard | null = playedCardData
    ? {
      ...playedCardData,
      owner: playerId,
      temporary_effects: [...playedCardData.temporary_effects], // Preserve existing temporary effects
      card_modifiers_positive: { top: 0, right: 0, bottom: 0, left: 0 },
      card_modifiers_negative: { top: 0, right: 0, bottom: 0, left: 0 },
      // Preserve the power_enhancements from the hydrated card data (includes power-ups)
      power_enhancements: playedCardData.power_enhancements,
      current_power: { ...playedCardData.base_card_data.base_power },
    }
    : null;

  // Transfer tile effect to card if present and applicable
  if (card && existingTileEffect) {
    tileEffectTransferred = transferTileEffectToCard(card, existingTileEffect);
    // Check if the transferred effect was a curse
    if (tileEffectTransferred && existingTileEffect.status === TileStatus.Cursed) {
      curseTransferred = true;
    }
  }

  // Recalculate power after potential tile effect transfer
  if (card) {
    card.current_power = updateCurrentPower(card);
  }

  // Only preserve terrain effects (water/lava) on the tile - other effects (curses, boosts) are consumed
  const preserveTileEffect = existingTileEffect?.terrain !== undefined;

  const boardCell: BoardCell = {
    card,
    tile_enabled: true,
    tile_effect: preserveTileEffect ? existingTileEffect : undefined,
  };

  return { boardCell, tileEffectTransferred, curseTransferred };
}

/**
 * Resolves combat between the placed card and adjacent cards
 */
type CombatResult = {
  state: GameState;
  events: BaseGameEvent[];
};
export function resolveCombat(
  gameState: GameState,
  position: BoardPosition,
  playerId: string,
  /** Player-chosen target, forwarded to AfterCombat abilities (Namazu's side pick). */
  targetPosition?: BoardPosition
): CombatResult {
  const events: BaseGameEvent[] = [];

  try {
    const directions: {
      dx: number;
      dy: number;
      from: keyof PowerValues;
      to: keyof PowerValues;
    }[] = [
        { dx: 0, dy: -1, from: "top", to: "bottom" }, // Card above
        { dx: 1, dy: 0, from: "right", to: "left" }, // Card to the right
        { dx: 0, dy: 1, from: "bottom", to: "top" }, // Card below
        { dx: -1, dy: 0, from: "left", to: "right" }, // Card to the left
      ];

    const placedCell = gameState.board[position.y][position.x];

    if (placedCell.card)
      events.push(
        ...triggerAbilities(TriggerMoment.BeforeCombat, {
          state: gameState,
          triggerCard: placedCell.card,
          triggerMoment: TriggerMoment.BeforeCombat,
          position,
        })
      );

    if (!placedCell || !placedCell.card) {
      return { state: gameState, events };
    }

    const placedCardId = placedCell.card.user_card_instance_id;

    for (const dir of directions) {
      // An ability triggered by an earlier flip may have destroyed or moved
      // the placed card; stop combat rather than read power off null.
      if (
        gameState.board[position.y][position.x]?.card?.user_card_instance_id !==
        placedCardId
      ) {
        break;
      }

      const nx = position.x + dir.dx;
      const ny = position.y + dir.dy;

      if (
        nx >= 0 &&
        nx < gameState.board.length && // Assuming BOARD_SIZE is 4
        ny >= 0 &&
        ny < gameState.board.length &&
        gameState.board[ny][nx] &&
        gameState.board[ny][nx]?.card &&
        gameState.board[ny][nx]?.tile_enabled === true
      ) {
        const adjacentCell = gameState.board[ny][nx]!;
        if (!adjacentCell.card) continue;

        if (adjacentCell.card.owner !== playerId) {
          const placedCardPower = placedCell.card.current_power[dir.from];
          const adjacentCardPower = adjacentCell.card.current_power[dir.to];

          // FAULT: no standard combat across a cracked edge. Abilities are
          // unaffected. Only a would-be capture gets feedback; a blocked loss
          // or tie is a non-event.
          if (isEdgeFaulted(gameState, position, dir.from)) {
            if (placedCardPower > adjacentCardPower) {
              events.push({
                type: EVENT_TYPES.COMBAT_BLOCKED_BY_FAULT,
                eventId: uuidv4(),
                timestamp: Date.now(),
                sourcePlayerId: playerId,
                attacker: { x: position.x, y: position.y },
                defender: { x: nx, y: ny },
                side: dir.from,
                delayAfterMs: 400,
              } as BaseGameEvent);
            }
            continue;
          }

          if (placedCardPower > adjacentCardPower) {
            // flipCard owns all defeat-prevention logic (lockedTurns,
            // BlockDefeat effect, self-defense and ally combat resolvers).
            // It returns CARD_DEFENDED + OnDefend events when prevented.
            events.push(
              ...flipCard(
                gameState,
                position,
                adjacentCell.card,
                placedCell.card,
                undefined,
                {
                  forcedOwnerId: playerId,
                  combatType: COMBAT_TYPES.STANDARD,
                  clash: {
                    attacker: { x: position.x, y: position.y },
                    attackerSide: dir.from,
                    defenderSide: dir.to,
                    attackerPower: placedCardPower,
                    defenderPower: adjacentCardPower,
                    outcome: "win",
                  },
                }
              )
            );
          } else {
            // If the placed card was weakened earlier in THIS combat (e.g.
            // Okuri-inu's Hunter's Mark -2 after it flipped the first enemy)
            // and that weakening is why this neighbor now defends, give that
            // debuff a full beat so the client's number visibly drops before
            // the defend animation plays — otherwise the card still shows its
            // higher pre-debuff power while defending, which reads as a bug.
            holdPlacedCardDebuffBeforeDefend(
              events,
              placedCell.card.user_card_instance_id
            );

            events.push({
              type: EVENT_TYPES.CARD_DEFENDED,
              eventId: uuidv4(),
              timestamp: Date.now(),
              sourcePlayerId: playerId,
              cardId: adjacentCell.card.user_card_instance_id,
              position: {
                x: nx,
                y: ny,
              },
              animation: "defend",
              clash: {
                attacker: { x: position.x, y: position.y },
                attackerSide: dir.from,
                defenderSide: dir.to,
                attackerPower: placedCardPower,
                defenderPower: adjacentCardPower,
                outcome: placedCardPower === adjacentCardPower ? "tie" : "lose",
              },
            } as CardEvent);
            recordClash(events[events.length - 1], gameState, placedCell.card);

            events.push(
              ...triggerAbilities(TriggerMoment.OnDefend, {
                state: gameState,
                triggerCard: adjacentCell.card,
                triggerMoment: TriggerMoment.OnDefend,
                flippedCard: adjacentCell.card,
                flippedBy: placedCell.card,
                position,
              })
            );
          }
        }
      }
    }

    if (placedCell.card)
      events.push(
        ...triggerAbilities(TriggerMoment.AfterCombat, {
          state: gameState,
          triggerCard: placedCell.card,
          triggerMoment: TriggerMoment.AfterCombat,
          position,
          targetPosition,
        })
      );

    return { state: gameState, events };
  } catch (error) {
    console.error(
      `[DEBUG] Error in resolveCombat: ${error instanceof Error ? error.message : String(error)
      }`
    );
    console.error(
      `[DEBUG] Error stack: ${error instanceof Error ? error.stack : "No stack trace"
      }`
    );
    throw error;
  }
}

export function flipCard(
  state: GameState,
  position: BoardPosition,
  target: InGameCard,
  source: InGameCard,
  customAttackAnimation?: string,
  metadata?: {
    achievementBatchId?: string;
    forcedOwnerId?: string;
    overrideProtection?: boolean;
    combatType?: (typeof COMBAT_TYPES)[keyof typeof COMBAT_TYPES];
    /** Edge-combat detail, set only by resolveCombat (see CardEvent.clash). */
    clash?: ClashInfo;
  }
): BaseGameEvent[] {
  const defeatingPlayerId = metadata?.forcedOwnerId ?? state.current_player_id;
  const targetPosition = getPositionOfCardById(
    target.user_card_instance_id,
    state.board
  );

  // Helper to build the events emitted when a flip is prevented. Includes
  // CARD_DEFENDED + OnDefend trigger so all prevention paths behave consistently.
  // protectingCard is the card whose ability prevented the defeat (e.g. the ally
  // Harbor Guardian, or the target itself for self-defense). When provided, its
  // ability sound_effect is stamped onto the CARD_DEFENDED event so the client
  // can play it — the defend event is born outside triggerAbilities, so the
  // normal sound-stamping path never reaches it.
  const buildDefendedEvents = (
    preventionEvents: BaseGameEvent[] = [],
    protectingCard?: InGameCard,
    defendAnimation?: string
  ): BaseGameEvent[] => {
    const out: BaseGameEvent[] = [...preventionEvents];
    if (!targetPosition) return out;
    // Prefer the explicit protector's ability sound; otherwise fall back to a
    // sound stashed on a BlockDefeat effect (e.g. Kane's Pure Waters applies the
    // protection earlier and records its sound on the effect).
    const blockDefeatSound = target.temporary_effects.find(
      (effect) => effect.type === EffectType.BlockDefeat
    )?.data?.soundEffect as string | undefined | null;
    const defendSoundEffect =
      protectingCard?.base_card_data?.special_ability?.sound_effect ??
      blockDefeatSound ??
      undefined;
    out.push({
      type: EVENT_TYPES.CARD_DEFENDED,
      eventId: uuidv4(),
      timestamp: Date.now(),
      sourcePlayerId: defeatingPlayerId,
      cardId: target.user_card_instance_id,
      // Special attacks have no edge clash. Only point the shark at a public attacker.
      ...(!metadata?.clash &&
        getAbilityId(target.base_card_data.special_ability ?? undefined) === "kamohoalii_oceans_shield" &&
        getPositionOfCardById(source.user_card_instance_id, state.board)
        ? { sourceCardId: source.user_card_instance_id } : {}),
      position: targetPosition,
      // A protector can supply its own shield VFX (e.g. "harbor-protection");
      // otherwise fall back to the generic defend animation.
      animation: defendAnimation ?? "defend",
      ...(defendSoundEffect ? { soundEffect: defendSoundEffect } : {}),
      ...(metadata?.clash
        ? { clash: { ...metadata.clash, outcome: "prevented" as const } }
        : {}),
    } as CardEvent);
    if (metadata?.clash) recordClash(out[out.length - 1], state, source, protectingCard);
    out.push(
      ...triggerAbilities(TriggerMoment.OnDefend, {
        state,
        triggerCard: target,
        triggerMoment: TriggerMoment.OnDefend,
        flippedCard: target,
        flippedBy: source,
        position: targetPosition,
      })
    );
    return out;
  };

  // preFlipEvents holds events emitted by self-defense resolvers that didn't
  // prevent the flip — they still need to surface alongside the flip events
  // (matching prior resolveCombat behavior).
  const preFlipEvents: BaseGameEvent[] = [];

  // Trickster's Gambit and any other caller that should bypass all defenses
  // can set overrideProtection to skip the checks below.
  if (!metadata?.overrideProtection) {
    if (target.lockedTurns > 0) {
      // Soul-lock is suppressed when the locking card is silenced. The matching
      // BlockDefeat effect (added by hel_soul) drives this via the check below,
      // so here we only skip ahead — don't early-return yet.
      const lockEffect = target.temporary_effects.find(
        (e) =>
          e.type === EffectType.BlockDefeat &&
          e.sourceCardInstanceId === target.lockedBy,
      );
      const lockSuppressed =
        lockEffect !== undefined &&
        isProtectionSuppressed(lockEffect, state.board);
      if (!lockSuppressed) {
        return buildDefendedEvents();
      }
    }

    const activeBlockDefeat = target.temporary_effects.find(
      (effect) =>
        effect.type === EffectType.BlockDefeat &&
        !isProtectionSuppressed(effect, state.board),
    );
    if (activeBlockDefeat) {
      if (!simulationContext.isInSimulation()) {
        emitAchievementEvent({
          userId: target.owner,
          eventType: "power_buff_applied",
          eventData: {
            source_ability_id: activeBlockDefeat.data?.sourceAbilityId ?? "kane_pure_waters",
            turn_number: state.turn_number,
            target_card_id: target.user_card_instance_id,
            power_delta: 0,
            defeat_prevented_by_protection: true,
          },
        });
      }
      return buildDefendedEvents();
    }

    const combatType = metadata?.combatType ?? COMBAT_TYPES.STANDARD;

    // 1. Self-defense combat resolver (e.g. Ocean's Shield, Jormungandr's Shell).
    // Self-resolvers may emit side-effect events even when they don't prevent
    // defeat (matching prior resolveCombat behavior), so collect them and
    // only surface them once we know whether the flip proceeds.
    const selfResolver = isSilenced(target)
      ? undefined
      : getCombatResolver(target.base_card_data.special_ability ?? undefined);
    if (selfResolver) {
      const selfResult = selfResolver({
        flippedCard: target,
        triggerCard: source,
        triggerMoment: TriggerMoment.OnCombat,
        position: targetPosition ?? position,
        state,
        combatType,
      });
      recordAbility(state, target, "SelfDefense", selfResult.events ?? [], selfResult.preventDefeat);
      if (selfResult.events) {
        preFlipEvents.push(...selfResult.events);
      }
      if (selfResult.preventDefeat) {
        return buildDefendedEvents(preFlipEvents, target);
      }
    }

    // 2. Ally protection (e.g. Harbor Guardian). A silenced ally cannot protect.
    const allyCombatResolvers = getCardsByCondition(
      state.board,
      (card: InGameCard) => {
        if (card.user_card_instance_id === target.user_card_instance_id) {
          return false;
        }
        if (card.owner !== target.owner) return false;
        if (isSilenced(card)) return false;
        return !!getCombatResolver(
          card.base_card_data.special_ability ?? undefined
        );
      }
    );

    for (const ally of allyCombatResolvers) {
      const allyResolver = getCombatResolver(
        ally.base_card_data.special_ability ?? undefined
      );
      if (!allyResolver) continue;

      const allyResult = allyResolver({
        flippedCard: target,
        triggerCard: ally,
        flippedBy: source,
        triggerMoment: TriggerMoment.OnCombat,
        position: targetPosition ?? position,
        state,
        combatType,
      });

      recordAbility(state, ally, "AllyDefense", allyResult.preventDefeat ? allyResult.events ?? [] : [], allyResult.preventDefeat);
      if (allyResult.preventDefeat) {
        const allyEvents = allyResult.events ?? [];
        return buildDefendedEvents(
          [...preFlipEvents, ...allyEvents],
          ally,
          allyResult.defendAnimation
        );
      }
    }
  }

  const events: BaseGameEvent[] = [...preFlipEvents];
  const sourceTotalPowerBefore = getCardTotalPower(source);
  const targetTotalPowerBefore = getCardTotalPower(target);

  // Capture the defeated card's owner BEFORE the switch below. Flip-reaction
  // abilities read this (not the mutable `target.owner`) to tell whose card was
  // defeated, so their event emission can be reordered to animate after the
  // flip without inverting owner comparisons.
  const defeatedOriginalOwner = target.owner;

  // Clear defeat-prevention state before OnFlip triggers fire, so a fresh
  // soul-lock (hel_soul) applied during OnFlip isn't immediately wiped.
  target.temporary_effects = target.temporary_effects.filter(
    (e) => e.type !== EffectType.BlockDefeat,
  );
  target.lockedTurns = 0;
  target.lockedBy = null;

  // Compute OnFlip abilities while state is still pre-switch (some read the
  // board/owner as it was at the moment of the flip). Their EVENTS, however,
  // are buffered and pushed *after* the CARD_FLIPPED event below so the flip
  // animates first and its consequences follow.
  const onFlipEvents = triggerAbilities(TriggerMoment.OnFlip, {
    state,
    triggerCard: source,
    triggerMoment: TriggerMoment.OnFlip,
    flippedCard: target,
    defeatedOriginalOwner,
    position,
  });

  target.owner = metadata?.forcedOwnerId ?? state.current_player_id;
  target.defeats.push({
    user_card_instance_id: source.user_card_instance_id,
    base_card_id: source.base_card_id,
    name: source.base_card_data.name,
  });

  if (!targetPosition) {
    // No board position to animate a flip at; still surface the OnFlip effects.
    events.push(...onFlipEvents);
    return events;
  }

  // Check if the source card has a custom attack animation
  const attackAnimation =
    customAttackAnimation || source.base_card_data.attack_animation;

  events.push({
    type: EVENT_TYPES.CARD_FLIPPED,
    eventId: uuidv4(),
    timestamp: Date.now(),
    sourcePlayerId: defeatingPlayerId,
    sourceCardId: source.user_card_instance_id,
    cardId: target.user_card_instance_id,
    position: targetPosition,
    animation: attackAnimation || "attack",
    // Lead-in beat: let the attack land, then a gap before flip-consequence
    // buffs/debuffs (Demon Bane, Hunter's Mark, …) animate as their own beat.
    delayAfterMs: FLIP_TO_CONSEQUENCE_BEAT_MS,
    ...(metadata?.clash ? { clash: metadata.clash } : {}),
  } as CardEvent);

  if (metadata?.clash) recordClash(events[events.length - 1], state, source);

  // Flip-consequence events animate after the flip.
  events.push(...onFlipEvents);

  events.push(
    ...triggerAbilities(TriggerMoment.OnFlipped, {
      state,
      triggerCard: target,
      triggerMoment: TriggerMoment.OnFlipped,
      flippedBy: source,
      defeatedOriginalOwner,
      position: targetPosition,
    })
  );

  // Track daily progress, fail silently
  if (!simulationContext.isInSimulation()) {
    try {
      const setId = source.base_card_data?.set_id;

      emitAchievementEvent({
        userId: defeatingPlayerId,
        eventType: "card_flipped",
        eventData: {
          turn_number: state.turn_number,
          source_card_id: source.user_card_instance_id,
          batch_id: metadata?.achievementBatchId ?? null,
          source_card_name: source.base_card_data?.name ?? null,
          source_ability_id: getAbilityId(
            source.base_card_data?.special_ability ?? undefined
          ),
          source_original_owner: source.original_owner,
      source_total_power_before: sourceTotalPowerBefore,
      target_total_power_before: targetTotalPowerBefore,
          target_card_id: target.user_card_instance_id,
          target_card_name: target.base_card_data?.name ?? null,
          target_tags: target.base_card_data?.tags ?? [],
        },
      });

      emitDailyTaskEvent({ type: "defeat", userId: defeatingPlayerId, setId });
    } catch { }
  }

  return events;
}

// These scenes need a public origin even when several copies of the same
// ability fire together. Do not attach a caster to private hand triggers.
// Shared animation labels cannot identify these waits. Count the first
// public outcome once per cast, matching the client scene planner's rest.
const sceneRest = new Map<string, number>([
  ["njord_sea", 2400],
  ["poliahu_icy_presence", 2390],
  ["okuriinu_hunters_mark", 1400],
  ["kamohoalii_oceans_shield", 1850], // Includes bringing the hand card forward.
  ["heimdall_block", 1320],
  ["jorogumo_web_curse", 1790],
  ["yamabiko_echo_power", 1960],
  ["gashadokuro_bone_chill", 1330],
  ["ushi_oni_shore_fury", 1580],
  ["nurarihyon_slipstream", 1940],
]);
const sceneAbilities = new Set([
  ...sceneRest.keys(),
  "vidar_vengeance", "mooinanea_sacred_spring", "odin_foresight", "maui_sun_trick", "ran_pull", "hachiman_warriors_aura",
  "surtr_flames", "urashima_time_shift", "nightmarchers_dread_aura",
  "tsukuyomi_moons_balance", "amaterasu_radiant_blessing", "bragi_inspire",
  "ragnarok_worlds_end", "kane_pure_waters", "hiaka_cleansing_hula",
  "milu_spirit_bind", "kamapuaa_wild_shift", "lono_fertile_ground",
]);

function sceneSource(card: InGameCard, state: GameState): string | undefined {
  if (simulationContext.isInSimulation()) return;
  const ability = getAbilityId(card.base_card_data.special_ability ?? undefined);
  if (!ability || !sceneAbilities.has(ability)) return;
  const id = card.user_card_instance_id;
  return getPositionOfCardById(id, state.board) ? id : undefined;
}

/**
 * Stamp DB-sourced ability metadata onto the events an ability just produced:
 *   • soundEffect – fill from the ability's sound_effect when the event doesn't
 *     already carry one, so the client can play it. Filled (not overwritten) so
 *     an ability that sets a per-event sound wins.
 *   • effectName  – on CARD_POWER_CHANGED events ONLY, overwrite with the
 *     ability's DB name so floating-text labels always reflect the database
 *     (abilities set hardcoded options.name strings that can drift).
 *
 * Mutates the events in place. No-op fields are left untouched.
 */
function stampAbilityMetadata(
  events: BaseGameEvent[],
  ability: { id?: string; ability_id?: string; name?: string; sound_effect?: string | null },
  boardSource?: string,
): void {
  if (boardSource && events.length) {
    const rest = sceneRest.get(getAbilityId(ability) ?? "");
    if (rest) events[0].vfxSceneMs = rest;
    // Vidar can attack later without gaining The Iron Shoe again.
    if (getAbilityId(ability) === "vidar_vengeance" && events[0].animation === "triangle-shield")
      events[0].vfxSceneMs = 2200;
  }
  for (const event of events) {
    // The sound belongs to the captures: a gambit that takes nothing is silent.
    if (event.type === EVENT_TYPES.GAMBIT_ROLLED) continue;
    if (boardSource) event.vfxSourceId ??= boardSource;
    if (ability.sound_effect && !event.soundEffect) {
      event.soundEffect = ability.sound_effect;
    }
    if (
      event.type === EVENT_TYPES.CARD_POWER_CHANGED &&
      ability.name &&
      !(event as CardPowerChangedEvent).preserveEffectName
    ) {
      (event as CardPowerChangedEvent).effectName = ability.name;
    }
  }
}

export function triggerAbilities(
  trigger: TriggerMoment,
  context: Omit<TriggerContext, "triggerCard"> & { triggerCard?: InGameCard }
): BaseGameEvent[] {
  const events: BaseGameEvent[] = [];
  const { state } = context;

  // check the specific card
  if (context.triggerCard && !isSilenced(context.triggerCard)) {
    const triggerCard = context.triggerCard;
    if (triggerCard.base_card_data.special_ability) {
      const ability = triggerCard.base_card_data.special_ability;
      const abilityFunction = getAbilityHandler(ability);
      if (hasTrigger(ability, trigger) && abilityFunction) {
        // Create a properly typed context with required triggerCard
        const contextWithTrigger: TriggerContext = {
          ...context,
          triggerCard,
          triggerMoment: trigger,
        };
        // Check before invoking: the ability may move or remove its own card.
        const sourceId = sceneSource(triggerCard, state);
        const abilityEvents = invokeAbility(abilityFunction, contextWithTrigger, getAbilityId(ability));
        recordAbility(state, triggerCard, trigger, abilityEvents);
        stampAbilityMetadata(abilityEvents, ability, sourceId);
        events.push(...abilityEvents);
        updateAllBoardCards(state);
      }
    }
  }

  events.push(...triggerIndirectAbilities(trigger, context));

  return batchEvents(events, abilityBatchDelay(trigger));
}

/**
 * Fire OnTerrain abilities for terrain created by the stage that just ran.
 *
 * `producedEvents` is the slice of events that stage emitted; every
 * TILE_STATE_CHANGED carrying a `terrain` counts as one terrain change, and all
 * of them are handed to the handlers via `context.terrainEvents`. Handlers
 * filter by terrain themselves (Pele cares about lava, a future card might care
 * about water), which is why this is one trigger moment rather than one per
 * terrain type.
 *
 * Per-EVENT, not per-batch: Ragnarök lava-fills every empty tile in a single
 * OnPlace, and `terrainEvents.length` is what lets Pele gain per tile rather
 * than a flat +1 for the whole fill.
 *
 * Scans only the events passed in, never its own output. An OnTerrain ability
 * that itself creates terrain therefore does not re-trigger this pass — a
 * deliberate one-level-deep dispatch, matching how triggerTerrainDeckEffects is
 * already called at these same points.
 *
 * `resetTile` clears `tile_effect` outright and emits no terrain value, so
 * terrain REMOVAL does not trigger this. A conversion (Poliahu's lava->water)
 * goes through setTileStatus with terrain: Ocean and does trigger, as the new
 * water it is.
 */
export function triggerTerrainAbilities(
  state: GameState,
  producedEvents: BaseGameEvent[]
): BaseGameEvent[] {
  const terrainEvents = producedEvents.filter(
    (event) =>
      event.type === EVENT_TYPES.TILE_STATE_CHANGED &&
      (event as TileEvent).tile?.tile_effect?.terrain !== undefined
  ) as TileEvent[];

  if (terrainEvents.length === 0) return [];

  return triggerAbilities(TriggerMoment.OnTerrain, {
    state,
    triggerMoment: TriggerMoment.OnTerrain,
    position: { x: 0, y: 0 },
    terrainEvents,
  });
}

/**
 * Fire OnMove abilities for cards relocated by the stage that just ran.
 *
 * Same shape as triggerTerrainAbilities: `producedEvents` is that stage's event
 * slice, every CARD_MOVED in it counts as one move, and all of them are handed
 * to handlers via `context.moveEvents` so a single push that shifts several
 * cards is one dispatch rather than several.
 *
 * Movement only ever originates inside an ability (pushCardAway / pullCardsIn /
 * moveCardToPosition are the only CARD_MOVED emitters), which is why this is
 * called from the same post-ability points as the terrain dispatch instead of
 * being hooked into those utils — they take (card, position, board) with no
 * GameState and so cannot dispatch abilities themselves.
 *
 * Scans only the events passed in, never its own output, so an OnMove ability
 * that itself moves a card does not re-trigger this pass.
 */
export function triggerMoveAbilities(
  state: GameState,
  producedEvents: BaseGameEvent[]
): BaseGameEvent[] {
  const moveEvents: CardMovedEvent[] = [];
  for (const event of producedEvents) {
    if (event.type === EVENT_TYPES.CARD_MOVED) {
      const move = event as CardMovedEvent;
      moveEvents.push(move);
      if (move.swapCardId) {
        moveEvents.push({ ...move, cardId: move.swapCardId, swapCardId: undefined,
          fromPosition: move.toPosition, toPosition: move.fromPosition });
      }
    } else if (event.type === EVENT_TYPES.BOARD_QUADRANT_ROTATED) {
      // Quadrant rotation moves cards without per-card CARD_MOVED events (the
      // client animates the rotation as one), so expand it for OnMove here.
      moveEvents.push(...movesFromRotation(event as BoardQuadrantRotatedEvent));
    }
  }

  if (moveEvents.length === 0) return [];

  return triggerAbilities(TriggerMoment.OnMove, {
    state,
    triggerMoment: TriggerMoment.OnMove,
    position: { x: 0, y: 0 },
    moveEvents,
  });
}

export function triggerIndirectAbilities(
  trigger: TriggerMoment,
  context: Omit<TriggerContext, "triggerCard"> & { triggerCard?: InGameCard }
): BaseGameEvent[] {
  const events: BaseGameEvent[] = [];
  const { state, triggerCard = null } = context;

  let playerOrder = [];
  if (state.current_player_id === state.player1.user_id) {
    playerOrder = [state.player1, state.player2];
  } else {
    playerOrder = [state.player2, state.player1];
  }

  // Check in-hand variants
  for (const player of playerOrder) {
    for (const cardId of player.hand) {
      const card = state.hydrated_card_data_cache?.[cardId];
      if (card && card.base_card_data.special_ability) {
        const ability = card.base_card_data.special_ability;
        if (hasTrigger(ability, `Hand${trigger}` as TriggerMoment)) {
          const abilityFunction = getAbilityHandler(ability);
          if (!abilityFunction) continue;
          const contextWithTrigger: TriggerContext = {
            ...context,
            triggerCard: card,
            triggerMoment: `Hand${trigger}` as TriggerMoment,
          };
          if (triggerCard) {
            contextWithTrigger.originalTriggerCard = triggerCard;
          }
          const handAbilityEvents = invokeAbility(abilityFunction, contextWithTrigger, getAbilityId(ability));
          recordAbility(state, card, "Hand" + trigger, handAbilityEvents);
          stampAbilityMetadata(handAbilityEvents, ability);
          events.push(...handAbilityEvents);
        }
      }
    }
  }

  // Update all hand cards after processing hand abilities
  updateAllHandCards(state);

  // Check for "Any" variants
  const lifecycleTriggers = [
    TriggerMoment.OnRoundStart,
    TriggerMoment.OnRoundEnd,
    TriggerMoment.OnTurnStart,
    TriggerMoment.OnTurnEnd,
  ];

  // Collect all cards that need to be triggered BEFORE processing any of them.
  // This prevents cards from being processed multiple times if they move during iteration.
  const cardsToTrigger: Array<{
    card: InGameCard;
    position: BoardPosition;
    triggerMoment: TriggerMoment;
  }> = [];
  const processedCardIds = new Set<string>();

  for (let y = 0; y < state.board.length; y++) {
    for (let x = 0; x < state.board[y].length; x++) {
      const cell = state.board[y][x];
      if (
        cell.card &&
        cell.card.base_card_data.special_ability &&
        !isSilenced(cell.card)
      ) {
        const cardId = cell.card.user_card_instance_id;
        // Skip if we've already collected this card (prevents duplicates)
        if (processedCardIds.has(cardId)) continue;

        // OnTurnEnd means "at the end of YOUR turn": only the ending player's
        // cards fire. Filtered here so individual handlers don't each need an
        // owner === current_player_id gate. current_player_id is still the
        // ending player (endTurn fires this before the turn switch).
        if (
          trigger === TriggerMoment.OnTurnEnd &&
          cell.card.owner !== state.current_player_id
        ) {
          continue;
        }

        const ability = cell.card.base_card_data.special_ability;

        const isLifecycleTrigger = lifecycleTriggers.includes(trigger);
        const matches = isLifecycleTrigger
          ? hasTrigger(ability, trigger)
          : hasTrigger(ability, `Any${trigger}` as TriggerMoment);

        if (matches) {
          cardsToTrigger.push({
            card: cell.card,
            position: { x, y },
            triggerMoment: isLifecycleTrigger
              ? trigger
              : (`Any${trigger}` as TriggerMoment),
          });
          processedCardIds.add(cardId);
        }
      }
    }
  }

  // Now process all collected cards
  for (const { card, position, triggerMoment } of cardsToTrigger) {
    const ability = card.base_card_data.special_ability;
    if (!ability) continue; // Safety check (shouldn't happen, but TypeScript needs it)

    const anyContext: TriggerContext = {
      ...context,
      triggerCard: card,
      triggerMoment,
      position,
    };

    if (triggerCard) {
      anyContext.originalTriggerCard = triggerCard;
    }

    const handler = getAbilityHandler(ability);
    const sourceId = sceneSource(card, state);
    const abilityEvents = handler && invokeAbility(handler, anyContext, getAbilityId(ability));
    if (abilityEvents) {
      recordAbility(state, card, triggerMoment, abilityEvents);
      stampAbilityMetadata(abilityEvents, ability, sourceId);
      events.push(...abilityEvents);
    }
  }

  // Recompute board cards' current_power after the Any*/lifecycle abilities
  // above. These handlers (e.g. Moon's Balance on OnRoundEnd) apply temporary
  // effects to BOARD targets but don't recompute current_power themselves, and
  // unlike triggerAbilities' direct-card branch this path never called
  // updateAllBoardCards — so a debuffed board card was serialized with stale
  // power and the client showed the old value until the next state push.
  updateAllBoardCards(state);

  return batchEvents(events, abilityBatchDelay(trigger));
}

export function updateAllBoardCards(gameState: GameState) {
  //Update board card's current powers
  const size = gameState.board.length;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cell = gameState.board[y][x];
      if (!cell?.card) continue;

      cell.card.current_power = updateCurrentPower(cell.card, gameState.board);

      const cachedCard =
        gameState.hydrated_card_data_cache?.[cell.card.user_card_instance_id];
      if (cachedCard) {
        cachedCard.current_power = cell.card.current_power;
      }
    }
  }
}

export function updateAllHandCards(gameState: GameState) {
  // Update player1's hand cards
  for (const cardId of gameState.player1.hand) {
    const card = gameState.hydrated_card_data_cache?.[cardId];
    if (card) {
      refreshMechanicTilePower(card);
      card.current_power = updateCurrentPower(card);
    }
  }

  // Update player2's hand cards
  for (const cardId of gameState.player2.hand) {
    const card = gameState.hydrated_card_data_cache?.[cardId];
    if (card) {
      refreshMechanicTilePower(card);
      card.current_power = updateCurrentPower(card);
    }
  }
}

/**
 * Handles game over logic
 */
export function handleGameOver(gameState: GameState): GameState {
  const newState = _.cloneDeep(gameState);

  // Determine winner based on scores
  if (newState.player1.score > newState.player2.score) {
    newState.status = GameStatus.COMPLETED;
    newState.winner = newState.player1.user_id;
  } else if (newState.player2.score > newState.player1.score) {
    newState.status = GameStatus.COMPLETED;
    newState.winner = newState.player2.user_id;
  } else {
    newState.status = GameStatus.COMPLETED;
    newState.winner = null; // Draw
  }

  return newState;
}

/**
 * Synchronous version of drawCard for use in abilities.
 * Only handles state modification, not card hydration.
 * Returns events to indicate card was drawn.
 * NOTE: Cards drawn via this function need to be hydrated separately
 * using hydrateGameStateCards() before sending to client.
 */
export function drawCardSync(
  gameState: GameState,
  playerId: string
): BaseGameEvent[] {
  const events: BaseGameEvent[] = [];

  // Get the player's deck and hand
  const player =
    gameState.player1.user_id === playerId
      ? gameState.player1
      : gameState.player2;

  // Check if player can draw a card
  if (
    player.deck.length === 0 ||
    player.hand.length >= gameState.max_cards_in_hand
  ) {
    return events; // Cannot draw
  }

  // Draw the card
  const drawnInstanceId = player.deck.shift()!;
  player.hand.push(drawnInstanceId);

  // Create draw event
  events.push({
    type: EVENT_TYPES.CARD_DRAWN,
    eventId: uuidv4(),
    timestamp: Date.now(),
    sourcePlayerId: playerId,
    cardId: drawnInstanceId,
  } as CardEvent);

  return events;
}

export function discardCardSync(
  gameState: GameState,
  playerId: string,
  cardIndex: number | null = null
): BaseGameEvent[] {
  const events: BaseGameEvent[] = [];
  const player =
    gameState.player1.user_id === playerId
      ? gameState.player1
      : gameState.player2;

  if (cardIndex === null) {
    cardIndex = _.random(0, player.hand.length - 1);
  }

  if (cardIndex < 0 || cardIndex >= player.hand.length) {
    return events; // Invalid index
  }

  const discardedCardId = player.hand.splice(cardIndex, 1)[0];
  if (player.revealed_hand_ids) {
    player.revealed_hand_ids = player.revealed_hand_ids.filter(id => player.hand.includes(id));
  }
  player.discard_pile.push(discardedCardId);

  events.push({
    type: EVENT_TYPES.CARD_DISCARDED,
    eventId: uuidv4(),
    timestamp: Date.now(),
    sourcePlayerId: playerId,
    cardId: discardedCardId,
  } as CardEvent);

  return events;
}

/**
 * Hydrates any missing cards in the game state's hydrated_card_data_cache.
 * This should be called after abilities that use drawCardSync to ensure
 * all cards in hands are available for the frontend to display.
 */
export async function hydrateGameStateCards(
  gameState: GameState
): Promise<void> {
  if (!gameState.hydrated_card_data_cache) {
    gameState.hydrated_card_data_cache = {};
  }

  const missingCardIds = new Set<string>();

  // Check player1's hand for missing cards
  for (const cardId of gameState.player1.hand) {
    if (!gameState.hydrated_card_data_cache[cardId]) {
      missingCardIds.add(cardId);
    }
  }

  // Check player2's hand for missing cards
  for (const cardId of gameState.player2.hand) {
    if (!gameState.hydrated_card_data_cache[cardId]) {
      missingCardIds.add(cardId);
    }
  }

  // Check board cards for missing cards
  for (const row of gameState.board) {
    for (const cell of row) {
      if (cell.card && cell.card.user_card_instance_id) {
        const cardId = cell.card.user_card_instance_id;
        if (!gameState.hydrated_card_data_cache[cardId]) {
          missingCardIds.add(cardId);
        }
      }
    }
  }

  // Hydrate all missing cards in a single batched query
  const ids = Array.from(missingCardIds);
  if (ids.length === 0) {
    return;
  }

  try {
    const hydratedMap = await GameLogic.hydrateCardInstances(ids);
    for (const [cardId, cardData] of hydratedMap) {
      gameState.hydrated_card_data_cache![cardId] = cardData;
    }
  } catch (error) {
    console.error(`Failed to hydrate cards ${ids.join(", ")}:`, error);
  }
}
