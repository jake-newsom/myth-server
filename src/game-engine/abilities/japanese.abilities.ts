import {
  BoardPosition,
  InGameCard,
  PowerValues,
  TileStatus,
  TriggerMoment,
} from "../../types";
import {
  AbilityMap,
  COMBAT_TYPES,
  CombatResolverMap,
} from "../../types/game-engine.types";
import {
  addTempBuff,
  buff,
  debuff,
  getAdjacentCards,
  getAlliesAdjacentTo,
  isEdge,
  getCardsByCondition,
  getEnemiesAdjacentTo,
  getAdjacentPositions,
  getTileAtPosition,
  tileStatusEvents,
  addTempDebuff,
  getCardTotalPower,
  getCardTotalPowerAtPlay,
  getCardsInSameRow,
  getCardsInSameColumn,
  removeTemporaryBuffs,
  getOpponentId,
  getDiagonallyAdjacentCards,
  destroyCardAtPosition,
  createOrUpdateBuff,
  removeBuffsByCondition,
  createOrUpdateDebuff,
  updateCurrentPower,
  getEmptyAdjacentTiles,
  resolveTargetCard,
  disableAbilities,
} from "../ability.utils";
import {
  BaseGameEvent,
  CardPowerChangedEvent,
  EVENT_TYPES,
} from "../game-events";
import { flipCard } from "../game.utils";
import { getPositionOfCardById, getCardHighestPower } from "../ability.utils";
import { randomInt } from "../simulation.rng";
import {
  boardLineEdges,
  faultsChangedEvent,
  openFaults,
  pickEarthshakerSide,
  sideTowards,
} from "../battleMechanic.faults";
import { v4 as uuidv4 } from "uuid";

/**
 * All japanese cards:
 * - If a Japanese card remains unflipped for 2 turns it gains +2 power
 * - If a Japanese card is not adjacent to any enemies when place it cannot be defeated next turn
 * - If a Japanese card is defeated, all adjacent tiles are cursed for 1 turn
 */

export const japaneseCombatResolvers: CombatResolverMap = {};

export const japaneseAbilities: AbilityMap = {
  // Moon's Balance: Each round reduce the strongest enemy's power by 1 on each side,
  // and add +1 to each side of the weakest card in the owner's hand.
  tsukuyomi_moons_balance: (context) => {
    const { triggerCard, state } = context;
    const gameEvents: BaseGameEvent[] = [];
    const HAND_POSITION: BoardPosition = { x: -1, y: -1 };

    const enemies = getCardsByCondition(
      state.board,
      (card) => card.owner !== triggerCard.owner,
    );

    if (enemies.length > 0) {
      const strongestEnemy = enemies.reduce((strongest, current) =>
        getCardTotalPower(current) > getCardTotalPower(strongest)
          ? current
          : strongest,
      );
      const enemyPosition = getPositionOfCardById(
        strongestEnemy.user_card_instance_id,
        state.board,
      );
      if (enemyPosition) {
        const maxSidePower = getCardHighestPower(strongestEnemy).value;
        gameEvents.push(
          createOrUpdateDebuff(
            strongestEnemy,
            1000,
            2,
            "Moon's Balance",
            enemyPosition,
            {
              animation: "moons-balance",
              actingPlayerId: triggerCard.owner,
              sourceCard: triggerCard,
              sourcePlayerId: triggerCard.owner,
              turnNumber: state.turn_number,
              targetTotalPowerBefore: getCardTotalPower(strongestEnemy),
              targetMaxSidePowerBefore: maxSidePower,
            },
          ),
        );
      }
    }

    const owner =
      state.player1.user_id === triggerCard.owner
        ? state.player1
        : state.player2;
    const handCards = owner.hand
      .map((id) => state.hydrated_card_data_cache?.[id])
      .filter((card): card is InGameCard => !!card);

    if (handCards.length > 0) {
      const weakestHandCard = handCards.reduce((weakest, current) =>
        getCardTotalPower(current) < getCardTotalPower(weakest)
          ? current
          : weakest,
      );
      gameEvents.push(
        addTempBuff(weakestHandCard, 1000, 2, {
          name: "Moon's Balance",
          position: HAND_POSITION,
        }),
      );
      weakestHandCard.current_power = updateCurrentPower(weakestHandCard);
      if (
        state.hydrated_card_data_cache?.[weakestHandCard.user_card_instance_id]
      ) {
        state.hydrated_card_data_cache[weakestHandCard.user_card_instance_id] =
          weakestHandCard;
      }
    }

    return gameEvents;
  },

  // Frost Row: Enemies in the same row lose 1 power this turn.
  yuki_onna_frost_row: (context) => {
    const {
      position,
      triggerCard,
      state: { board },
    } = context;
    const gameEvents: BaseGameEvent[] = [];
    const batchId = `${triggerCard.user_card_instance_id}:${context.state.turn_number}:yukionna`;

    if (!position) return [];

    const enemiesInRow = getCardsInSameRow(position, board, triggerCard.owner);

    for (const enemy of enemiesInRow) {
      const enemyPosition = getPositionOfCardById(
        enemy.user_card_instance_id,
        board,
      );
      if (enemyPosition) {
        gameEvents.push(
          addTempDebuff(enemy, 3, -3, {
            name: "Frozen Breath",
            animation: "snow-swirl",
            position: enemyPosition,
            data: {
              actingPlayerId: triggerCard.owner,
              sourceCard: triggerCard,
              sourcePlayerId: triggerCard.owner,
              batchId,
              turnNumber: context.state.turn_number,
            },
          }),
        );
      }
    }

    return gameEvents;
  },

  // Web Curse: Adjacent tiles are cursed for 1 turn; new enemies have 0 power on the next turn.
  jorogumo_web_curse: (context) => {
    const { position, state, triggerCard } = context;
    const gameEvents: BaseGameEvent[] = [];

    if (!position) return [];

    const emptyAdjacentTiles = getEmptyAdjacentTiles(position, state.board);

    for (const { position: tilePos, tile } of emptyAdjacentTiles) {
      if (!tile || tile.card) {
        continue;
      }
      gameEvents.push(
        ...tileStatusEvents(
          tile,
          tilePos,
          {
            status: TileStatus.Cursed,
            turns_left: 3,
            animation_label: "web-curse",
            power: { top: -2, bottom: -2, left: -2, right: -2 },
            effect_duration: 3,
            applies_to_user: getOpponentId(triggerCard.owner, state),
            source_player_id: triggerCard.owner,
            source_card_id: triggerCard.user_card_instance_id,
            source_ability_id: "jorogumo_web_curse",
          },
          triggerCard.owner,
          triggerCard,
          { turnNumber: state.turn_number },
        ),
      );
    }

    return gameEvents;
  },

  // Slipstream: Each round steals a blessing from a random enemy
  nurarihyon_slipstream: (context) => {
    const {
      triggerCard,
      state: { board },
    } = context;

    const gameEvents: BaseGameEvent[] = [];

    const enemies = getCardsByCondition(
      board,
      (card) => card.owner !== triggerCard.owner,
    ).filter((card) => {
      return (
        card.temporary_effects.length > 0 &&
        card.temporary_effects.some((effect) => {
          const totalPower = Object.values(effect.power).reduce(
            (sum, val) => sum + val,
            0,
          );
          return totalPower > 0;
        })
      );
    });
    if (enemies.length === 0) return [];

    const randomEnemy = enemies[randomInt(enemies.length)];
    if (randomEnemy) {
      const enemyPosition = getPositionOfCardById(
        randomEnemy.user_card_instance_id,
        board,
      );
      const triggerPosition = getPositionOfCardById(
        triggerCard.user_card_instance_id,
        board,
      );

      //select a random buff from the enemy
      const buffs = randomEnemy.temporary_effects.filter((effect) => {
        const totalPower = Object.values(effect.power).reduce(
          (sum, val) => sum + val,
          0,
        );
        return totalPower > 0;
      });
      const randomBuff = buffs[randomInt(buffs.length)];
      //remove the buff from the enemy
      if (enemyPosition) {
        gameEvents.push(
          removeBuffsByCondition(
            randomEnemy,
            (effect) => effect.name === randomBuff.name,
            enemyPosition,
            "smoke-shrink",
          ),
        );
      }
      // add the buff to trigger card
      if (triggerPosition) {
        gameEvents.push(
          createOrUpdateBuff(
            triggerCard,
            1000,
            randomBuff.power,
            randomBuff.name ?? "Slipstream",
            triggerPosition,
            {
              ...randomBuff.data,
              animation: "smoke-shrink",
              actingPlayerId: triggerCard.owner,
              sourceCard: triggerCard,
              sourcePlayerId: triggerCard.owner,
              turnNumber: context.state.turn_number,
            },
          ),
        );
      }
    }

    return gameEvents;
  },

  // Hunter's Mark: When an ally is defeated, drain -1 from the attacker.
  okuriinu_hunters_mark: (context) => {
    const {
      flippedCard,
      triggerCard,
      originalTriggerCard,
      defeatedOriginalOwner,
      state: { board },
    } = context;

    if (
      flippedCard &&
      // The defeated card was one of my allies (compare its ORIGINAL owner,
      // captured pre-flip, so this is independent of when the trigger runs
      // relative to the ownership switch)...
      defeatedOriginalOwner === triggerCard.owner &&
      // ...and the attacker is an enemy.
      originalTriggerCard?.user_card_instance_id &&
      originalTriggerCard.owner !== triggerCard.owner
    ) {
      const position = getPositionOfCardById(
        originalTriggerCard.user_card_instance_id,
        board,
      );
      if (position) {
        return [
          addTempDebuff(originalTriggerCard, 1000, -2, {
            name: "Hunter's Mark",
            animation: "red-strike-grow",
            position,
          }),
        ];
      }
    }

    return [];
  },

  // Vengeful Bite: -1 to all adjacent enemies at the end of each round
  futakuchi_onna_vengeful_bite: (context) => {
    const {
      triggerCard,
      state: { board },
    } = context;
    const gameEvents: BaseGameEvent[] = [];
    const batchId = `${triggerCard.user_card_instance_id}:${context.state.turn_number}:futakuchi`;

    const position = getPositionOfCardById(
      triggerCard.user_card_instance_id,
      board,
    );
    if (!position) return [];

    const adjacentEnemies = getEnemiesAdjacentTo(
      position,
      board,
      triggerCard.owner,
    );

    for (const enemy of adjacentEnemies) {
      const enemyPosition = getPositionOfCardById(
        enemy.user_card_instance_id,
        board,
      );
      if (enemyPosition) {
        gameEvents.push(
          createOrUpdateDebuff(enemy, 1000, 1, "Hidden Maw", enemyPosition, {
            animation: "hidden-maw",
            actingPlayerId: triggerCard.owner,
            sourceCard: triggerCard,
            sourcePlayerId: triggerCard.owner,
            batchId,
            turnNumber: context.state.turn_number,
          }),
        );
      }
    }

    return gameEvents;
  },

  // Shore Fury: Gains +2 power if placed on an edge.
  ushi_oni_shore_fury: (context) => {
    const {
      position,
      triggerCard,
      state: { board },
    } = context;

    if (!position) return [];

    if (isEdge(position, board.length)) {
      return [
        buff(triggerCard, 2, {
          name: "Shore Fury",
          position,
        }),
      ];
    }

    return [];
  },

  // Echo Power: Matches the highest adjacent card's power this turn.
  yamabiko_echo_power: (context) => {
    const {
      position,
      triggerCard,
      state: { board },
    } = context;

    if (!position) return [];

    const adjacentCards = getAdjacentCards(position, board);
    if (adjacentCards.length === 0) return [];
    const adjacentEnemies = adjacentCards.filter(
      (card) => card.owner !== triggerCard.owner,
    );
    const copiedEnemy =
      adjacentEnemies.length > 0
        ? adjacentEnemies.reduce((strongest, current) =>
            getCardTotalPower(current) > getCardTotalPower(strongest)
              ? current
              : strongest,
          )
        : null;

    const myPowers = triggerCard.current_power;
    const buffs: PowerValues = {
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
    };

    for (const key of Object.keys(myPowers) as Array<keyof PowerValues>) {
      for (const card of adjacentCards) {
        const cardPowers = card.current_power;
        if (cardPowers[key] > myPowers[key]) {
          const powerDifference = cardPowers[key] - myPowers[key];
          if (powerDifference > buffs[key]) {
            buffs[key] = powerDifference;
          }
        }
      }
    }

    if (Object.values(buffs).some((value) => value > 0)) {
      return [
        addTempBuff(triggerCard, 3, buffs, {
          name: "Mountain's Mimicry",
          animation: "smoke-blue-flashes",
          position,
          data: {
            actingPlayerId: triggerCard.owner,
            sourceCard: triggerCard,
            sourcePlayerId: triggerCard.owner,
            turnNumber: context.state.turn_number,
            copied_target_card_id: copiedEnemy?.user_card_instance_id ?? null,
          },
        }),
      ];
    }

    return [];
  },

  // Erase Face: Remove all buffs from adjacent enemies.
  nopperabo_erase_face: (context) => {
    const {
      position,
      triggerCard,
      state: { board },
    } = context;
    const gameEvents: BaseGameEvent[] = [];

    if (!position) return [];

    const adjacentEnemies = getEnemiesAdjacentTo(
      position,
      board,
      triggerCard.owner,
    );

    for (const enemy of adjacentEnemies) {
      const enemyPosition = getPositionOfCardById(
        enemy.user_card_instance_id,
        board,
      );
      if (enemyPosition) {
        gameEvents.push(
          removeTemporaryBuffs(enemy, enemyPosition, "smoke-swirl"),
        );
      }
    }

    return gameEvents;
  },

  // Kibi Dango Treat: in hand or in play, gain +1 for each BEAST played and
  // +1 for each BEAST defeated. Both halves accumulate into one named buff.
  momotaro_allies_rally: (context) => {
    const {
      triggerCard,
      originalTriggerCard,
      flippedCard,
      triggerMoment,
      state: { board },
    } = context;
    const HAND_POSITION: BoardPosition = { x: -1, y: -1 };

    const isBeast = (card: InGameCard | null | undefined) =>
      (card?.base_card_data.tags ?? []).some(
        (tag) => String(tag).toLowerCase() === "beast",
      );

    // On a flip trigger the relevant card is the one defeated; on a place
    // trigger it is the card just played.
    const subject =
      triggerMoment === TriggerMoment.HandOnFlip ||
      triggerMoment === TriggerMoment.AnyOnFlip
        ? flippedCard
        : originalTriggerCard;

    if (!isBeast(subject)) return [];

    // Momotarō buffs HIMSELF — own tile when on the board, else the in-hand
    // sentinel. Never context.position (see Demon Bane).
    const buffPosition =
      getPositionOfCardById(triggerCard.user_card_instance_id, board) ??
      HAND_POSITION;

    return [
      createOrUpdateBuff(
        triggerCard,
        1000,
        1,
        "Kibi Dango Treat",
        buffPosition,
        {
          animation: "purple-grow",
          actingPlayerId: triggerCard.owner,
          sourceCard: triggerCard,
          sourcePlayerId: triggerCard.owner,
          turnNumber: context.state.turn_number,
        },
      ),
    ];
  },

  // Benkei
  // Steadfast Guard: Gain +1 for each adjacent enemy
  // Standing Death: in hand or in play, gain +1 whenever a WAR card is
  // DEFEATED (either side's). Accumulates via createOrUpdateBuff, so the gains
  // stack into one named effect that survives being played from hand.
  benkei_steadfast_guard: (context) => {
    const {
      triggerCard,
      flippedCard,
      state: { board },
    } = context;
    const HAND_POSITION: BoardPosition = { x: -1, y: -1 };

    const isWar = (flippedCard?.base_card_data.tags ?? []).some(
      (tag) => String(tag).toLowerCase() === "war",
    );
    if (!isWar) return [];

    // Benkei buffs HIMSELF. Point the buff at his own tile once on the board,
    // else the in-hand sentinel — never context.position, which on a flip
    // trigger is the flipped card's tile (the Demon Bane leak).
    const buffPosition =
      getPositionOfCardById(triggerCard.user_card_instance_id, board) ??
      HAND_POSITION;

    return [
      createOrUpdateBuff(
        triggerCard,
        1000,
        1,
        "Standing Death",
        buffPosition,
        {
          animation: "plasm-sphere",
          actingPlayerId: triggerCard.owner,
          sourceCard: triggerCard,
          sourcePlayerId: triggerCard.owner,
          turnNumber: context.state.turn_number,
        },
      ),
    ];
  },

  // Demon Bane: Gains +1 power when any demon is defeated
  minamoto_demon_bane: (context) => {
    const {
      triggerCard,
      flippedCard,
      state: { board },
    } = context;
    const HAND_POSITION: BoardPosition = { x: -1, y: -1 };

    if (
      flippedCard?.base_card_data.tags?.includes("demon") ||
      flippedCard?.base_card_data.tags?.includes("spirit")
    ) {
      // Minamoto buffs ITSELF. Point the buff at Minamoto's own tile if it's on
      // the board, else the in-hand sentinel so the client shows it only in the
      // owner's hand. Do NOT fall back to context.position — for an AnyOnFlip
      // trigger that is the *flipped card's* tile, which leaks "Demon Bane"
      // floating text onto the board (and onto the opponent's flip).
      const boardPosition = getPositionOfCardById(
        triggerCard.user_card_instance_id,
        board,
      );
      const buffPosition = boardPosition ?? HAND_POSITION;
      return [
        createOrUpdateBuff(triggerCard, 1000, 1, "Demon Bane", buffPosition, {
          actingPlayerId: triggerCard.owner,
          sourceCard: triggerCard,
          sourcePlayerId: triggerCard.owner,
          turnNumber: context.state.turn_number,
        }),
      ];
    }
    return [];
  },

  // When played, gain +2 for each adjacent card stronger than himself
  kintaro_beast_friend: (context) => {
    const {
      triggerCard,
      position,
      state: { board },
    } = context;
    const gameEvents: BaseGameEvent[] = [];

    if (!position) return [];

    const adjacentCards = getAdjacentCards(position, board);

    // +2 per stronger adjacent card, plus +2 if Minamoto no Raikō is in play
    // (either side) — Kintarō served under him.
    const raikoInPlay = getCardsByCondition(
      board,
      (card) => card.base_card_data.name === "Minamoto no Raikō",
    ).length > 0;

    const buffAmount =
      adjacentCards.filter(
        (enemy) => getCardTotalPower(enemy) > getCardTotalPower(triggerCard),
      ).length * 2 + (raikoInPlay ? 2 : 0);

    if (buffAmount > 0) {
      gameEvents.push(
        createOrUpdateBuff(
          triggerCard,
          1000,
          buffAmount,
          "Beast Friend",
          position,
          {
            animation: "phoenix-right",
            actingPlayerId: triggerCard.owner,
            sourceCard: triggerCard,
            sourcePlayerId: triggerCard.owner,
            turnNumber: context.state.turn_number,
          },
        ),
      );
    }

    return gameEvents;
  },

  // Time Shift: Nullify a chosen enemy card's special ability for 2 rounds.
  // The player picks the target on the board (any enemy card). When played by
  // the AI / on timeout no target is supplied, so the strongest enemy is chosen.
  urashima_time_shift: (context) => {
    if (!context.position) return [];

    // Any enemy card is a valid target.
    const target = resolveTargetCard(context, () => true);
    if (!target) return [];

    return [
      disableAbilities(target.card, 4 /* 2 rounds */, target.position, {
        name: "Time Shift",
        animation: "time-shift",
      }),
    ];
  },

  // Piercing Shot: Defeat (flip) a chosen enemy card whose total power is lower
  // than Tawara-todo's. The player picks the target on the board; when played by
  // the AI / on timeout no target is supplied, so the strongest valid enemy
  // (still weaker than Tawara) is chosen.
  tawara_piercing_shot: (context) => {
    const { position, triggerCard } = context;

    if (!position) return [];

    // Tawara's threshold uses his power as-played from hand (incl. hand buffs),
    // not tile-landing bonuses applied when he hit the board.
    const tawaraPower = getCardTotalPowerAtPlay(triggerCard);

    const target = resolveTargetCard(
      context,
      (enemy) => getCardTotalPower(enemy) < tawaraPower,
    );
    if (!target) return [];

    // Defeat = flip the card to Tawara's owner (handles defeat-prevention,
    // OnDefend triggers, ownership change). Not a destroy/remove.
    return flipCard(
      context.state,
      target.position,
      target.card,
      triggerCard,
      "centipede",
      { combatType: COMBAT_TYPES.SPECIAL },
    );
  },

  // Radiant Blessing: Grant +1 to a random card in the owner's hand when an ally is defeated
  amaterasu_radiant_blessing: (context) => {
    const { triggerCard, flippedCard, defeatedOriginalOwner, state } = context;
    const gameEvents: BaseGameEvent[] = [];
    const batchId = `${triggerCard.user_card_instance_id}:${state.turn_number}:amaterasu`;
    const HAND_POSITION: BoardPosition = { x: -1, y: -1 };

    // Fires when one of my allies was defeated. Compare the defeated card's
    // ORIGINAL owner (captured pre-flip) so this is independent of ownership-
    // switch timing.
    if (defeatedOriginalOwner === triggerCard.owner) {
      // Cave's Light bursts on the tile of the ally that was just defeated.
      // powerDelta 0 with no effectName means VFX only, no floating label.
      const defeatedPosition = flippedCard
        ? getPositionOfCardById(
            flippedCard.user_card_instance_id,
            state.board,
          )
        : undefined;
      if (defeatedPosition) {
        gameEvents.push({
          type: EVENT_TYPES.CARD_POWER_CHANGED,
          animation: "caves-light",
          eventId: uuidv4(),
          timestamp: Date.now(),
          cardId: flippedCard!.user_card_instance_id,
          powerDelta: 0,
          position: defeatedPosition,
        } as CardPowerChangedEvent);
      }

      const owner =
        state.player1.user_id === triggerCard.owner
          ? state.player1
          : state.player2;
      const handCards = owner.hand
        .map((id) => state.hydrated_card_data_cache?.[id])
        .filter((card): card is InGameCard => !!card);

      if (handCards.length > 0) {
        const randomHandCard = handCards[randomInt(handCards.length)];
        gameEvents.push(
          addTempBuff(randomHandCard, 1000, 1, {
            name: "Cave's Light",
            animation: "light-cross-spin",
            position: HAND_POSITION,
            data: {
              actingPlayerId: triggerCard.owner,
              sourceCard: triggerCard,
              sourcePlayerId: triggerCard.owner,
              batchId,
              turnNumber: state.turn_number,
            },
          }),
        );
        randomHandCard.current_power = updateCurrentPower(randomHandCard);
        if (
          state.hydrated_card_data_cache?.[randomHandCard.user_card_instance_id]
        ) {
          state.hydrated_card_data_cache[
            randomHandCard.user_card_instance_id
          ] = randomHandCard;
        }
      }
    }

    return gameEvents;
  },

  // Storm Breaker: Destroy the strongest enemy BEAST or DRAGON, gain +2 after.
  susanoo_storm_breaker: (context) => {
    const {
      triggerCard,
      state: { board },
    } = context;

    const gameEvents: BaseGameEvent[] = [];

    // +3 if Yamata no Orochi is in play (either side), checked BEFORE the
    // destroy: the card reads "gain, then destroy", and Orochi is usually the
    // very dragon Susanoo slays, so checking after never granted the buff.
    const orochiInPlay = getCardsByCondition(
      board,
      (card) => card.base_card_data.name === "Yamata no Orochi",
    ).length > 0;

    if (orochiInPlay) {
      const triggerPosition = getPositionOfCardById(
        triggerCard.user_card_instance_id,
        board,
      );
      if (triggerPosition) {
        gameEvents.push(
          addTempBuff(triggerCard, 1000, 3, {
            name: "Kusanagi's Strike",
            animation: "lightning-cloud",
            position: triggerPosition,
            data: {
              actingPlayerId: triggerCard.owner,
              sourceCard: triggerCard,
              sourcePlayerId: triggerCard.owner,
              turnNumber: context.state.turn_number,
            },
          }),
        );
      }
    }

    const enemyBeastsAndDragons = getCardsByCondition(board, (card) => {
      if (card.owner === triggerCard.owner) return false;
      const tags = (card.base_card_data.tags || []).map((tag) =>
        tag.toUpperCase(),
      );
      return tags.includes("BEAST") || tags.includes("DRAGON");
    });

    if (enemyBeastsAndDragons.length > 0) {
      const strongestEnemy = enemyBeastsAndDragons.reduce(
        (strongest, current) => {
          return getCardTotalPower(current) > getCardTotalPower(strongest)
            ? current
            : strongest;
        },
      );
      if (strongestEnemy) {
        const enemyPosition = getPositionOfCardById(
          strongestEnemy.user_card_instance_id,
          board,
        );
        if (enemyPosition) {
          const destroyEvent = destroyCardAtPosition(
            enemyPosition,
            board,
            "susanoo-storm-breaker",
            triggerCard.owner,
            triggerCard,
          );
          if (destroyEvent) gameEvents.push(destroyEvent);
        }
      }
    }

    return gameEvents;
  },

  // Divine Archery: at the end of YOUR turn, grant +1 to allies in your row
  // and +1 to a random WAR card in your hand.
  hachiman_warriors_aura: (context) => {
    const { position, triggerCard, state } = context;
    const gameEvents: BaseGameEvent[] = [];
    const batchId = `${triggerCard.user_card_instance_id}:${context.state.turn_number}:hachiman`;
    const HAND_POSITION: BoardPosition = { x: -1, y: -1 };

    if (!position) return [];

    // +1 to a random WAR card in the owner's hand.
    const owner =
      state.player1.user_id === triggerCard.owner ? state.player1 : state.player2;
    const warHandCards = owner.hand
      .map((id) => state.hydrated_card_data_cache?.[id])
      .filter((card): card is InGameCard => !!card)
      .filter((card) =>
        (card.base_card_data.tags ?? []).some(
          (tag) => String(tag).toLowerCase() === "war",
        ),
      );

    if (warHandCards.length > 0) {
      const target = warHandCards[randomInt(warHandCards.length)];
      gameEvents.push(
        addTempBuff(target, 1000, 1, {
          name: "Divine Archery",
          animation: "war-banner",
          position: HAND_POSITION,
          data: {
            actingPlayerId: triggerCard.owner,
            sourceCard: triggerCard,
            sourcePlayerId: triggerCard.owner,
            batchId,
            turnNumber: state.turn_number,
          },
        }),
      );
      target.current_power = updateCurrentPower(target);
      if (state.hydrated_card_data_cache) {
        state.hydrated_card_data_cache[target.user_card_instance_id] = target;
      }
    }

    const alliesInRow = getCardsInSameRow(
      position,
      state.board,
      getOpponentId(triggerCard.owner, state),
    );

    for (const ally of alliesInRow) {
      if (ally.user_card_instance_id === triggerCard.user_card_instance_id)
        continue;
      const allyPosition = getPositionOfCardById(
        ally.user_card_instance_id,
        state.board,
      );
      if (allyPosition) {
        const event = createOrUpdateBuff(ally, 1000, 1, "Divine Archery", allyPosition, {
          actingPlayerId: triggerCard.owner,
          sourceCard: triggerCard,
          sourcePlayerId: triggerCard.owner,
          batchId,
          turnNumber: context.state.turn_number,
          animation: "war-banner",
        });
        if (event) gameEvents.push(event);
      }
    }

    return gameEvents;
  },

  // Many Heads: Gains +1 power for each adjacent enemy.
  // -1 power to enemies in the same row and column
  yamata_many_heads: (context) => {
    const {
      position,
      triggerCard,
      state: { board },
    } = context;
    const gameEvents: BaseGameEvent[] = [];
    const batchId = `${triggerCard.user_card_instance_id}:${context.state.turn_number}:yamata`;
    if (!position) return [];

    const adjacentEnemiesInRow = getCardsInSameRow(
      position,
      board,
      triggerCard.owner,
    );
    const adjacentEnemiesInColumn = getCardsInSameColumn(
      position,
      board,
      triggerCard.owner,
    );

    const adjacentEnemies = [
      ...adjacentEnemiesInRow,
      ...adjacentEnemiesInColumn,
    ];

    if (adjacentEnemies.length > 0) {
      // Orochi's many-heads eruption plays on the tile Yamata was played on;
      // powerDelta 0 with no effectName means VFX only, no floating label.
      gameEvents.push({
        type: EVENT_TYPES.CARD_POWER_CHANGED,
        animation: "yamata-many-heads",
        eventId: uuidv4(),
        timestamp: Date.now(),
        cardId: triggerCard.user_card_instance_id,
        powerDelta: 0,
        position,
      } as CardPowerChangedEvent);
    }

    for (const enemy of adjacentEnemies) {
      const enemyPosition = getPositionOfCardById(
        enemy.user_card_instance_id,
        board,
      );
      if (enemyPosition) {
        gameEvents.push(
          debuff(enemy, -1, {
            name: "Eight-Fold Venom",
            animation: "purple-slashes",
            position: enemyPosition,
            data: {
              actingPlayerId: triggerCard.owner,
              sourceCard: triggerCard,
              sourcePlayerId: triggerCard.owner,
              batchId,
              turnNumber: context.state.turn_number,
            },
          }),
        );
      }
    }

    return gameEvents;
  },

  // Tidal Sweep: Defeats enemies diagonally if they have lower total power
  ryujin_tidal_sweep: (context) => {
    const {
      position,
      triggerCard,
      state: { board },
    } = context;
    const gameEvents: BaseGameEvent[] = [];
    const batchId = uuidv4();

    if (!position) return [];

    const enemies = getDiagonallyAdjacentCards(position, board, {
      owner: "enemy",
      playerId: triggerCard.owner,
    });
    for (const enemy of enemies) {
      if (getCardTotalPower(enemy) < getCardTotalPower(triggerCard)) {
        const enemyPosition = getPositionOfCardById(
          enemy.user_card_instance_id,
          board,
        );
        if (!enemyPosition) continue;

        gameEvents.push(
          ...flipCard(
            context.state,
            enemyPosition,
            enemy,
            triggerCard,
            "ryujin-surge",
            {
              achievementBatchId: batchId,
              combatType: COMBAT_TYPES.SPECIAL,
            },
          ),
        );
      }
    }

    if (gameEvents.length > 0) {
      // The dragon god's jewel pulses on Ryūjin's own tile when the sweep
      // flips anything; powerDelta 0 with no effectName means VFX only.
      gameEvents.unshift({
        type: EVENT_TYPES.CARD_POWER_CHANGED,
        animation: "ryujin-jewel",
        eventId: uuidv4(),
        timestamp: Date.now(),
        cardId: triggerCard.user_card_instance_id,
        powerDelta: 0,
        position,
      } as CardPowerChangedEvent);
    }

    return gameEvents;
  },

  // Bone Chill: All adjacent enemies lose 2 power.
  // Earthshaker (Namazu, AfterCombat): choose a side; a FAULT splits the board
  // along that WHOLE line until the end of the owner's next turn. The player
  // picks by tapping the adjacent tile on that side (reuses targetPosition);
  // AI / timeout / no target -> pickEarthshakerSide. The fault belongs to the
  // board: moving, defeating or destroying Namazu later never closes it.
  namazu_earthshaker: (context) => {
    const { position, triggerCard, targetPosition, state } = context;
    const onBoard =
      state.board[position.y]?.[position.x]?.card?.user_card_instance_id ===
      triggerCard.user_card_instance_id;
    if (!onBoard) return [];

    let side;
    if (targetPosition) {
      side = sideTowards(state, position, targetPosition);
      if (!side) throw new Error("Invalid ability target");
    } else {
      side = pickEarthshakerSide(state, position, triggerCard.owner);
    }
    if (!side) return [];

    const opened = openFaults(
      state,
      boardLineEdges(state, position, side),
      "card",
      triggerCard.user_card_instance_id
    );
    return [{ ...faultsChangedEvent(state, { opened }), position, delayAfterMs: 200 }];
  },

  gashadokuro_bone_chill: (context) => {
    const {
      position,
      triggerCard,
      state: { board },
    } = context;
    const gameEvents: BaseGameEvent[] = [];

    if (!position) return [];

    const adjacentEnemies = getEnemiesAdjacentTo(
      position,
      board,
      triggerCard.owner,
    );

    for (const enemy of adjacentEnemies) {
      const enemyPosition = getPositionOfCardById(
        enemy.user_card_instance_id,
        board,
      );
      if (enemyPosition) {
        gameEvents.push(
          debuff(enemy, -2, {
            name: "Bone Chill",
            animation: "red-lightning",
            position: enemyPosition,
          }),
        );
      }
    }

    return gameEvents;
  },
};
