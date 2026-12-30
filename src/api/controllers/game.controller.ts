import { battleExtras, prepareBattleResponse } from "../../game-engine/battle-vfx";
import { chooseOpening } from "../../game-engine/ai.neural";
import { Request, Response } from "express";
import { HttpError } from "../errors/httpError";
import { beginAchievementMove } from "../../game-engine/achievement.events";
import { GameLogic, GameStatus } from "../../game-engine/game.logic";
import { aiWorkerPool } from "../../game-engine/ai.worker-pool";
import {
  applyPlayerMulligan,
  bootstrapSoloMulliganForClient,
  finalizeMulliganIfReady,
  MAX_MULLIGAN_REPLACEMENTS,
  resolveLegacyMulliganBeforeAction,
} from "../../game-engine/game.mulligan";
import {
  clientSupportsMulligan,
  getClientVersionFromHeader,
} from "../../utils/clientVersion";
// import { AbilityRegistry } from "../../game-engine/ability.registry";
import { GameState, GameAction } from "../../types/game.types";
import * as validators from "../../game-engine/game.validators";
import { hydrateGameStateCards } from "../../game-engine/game.utils";
import * as _ from "lodash";

// Import Services
import DeckService, {
  DeckNotFoundError,
  DeckAccessError,
  EmptyDeckError,
  DeckBudgetError,
} from "../../services/deck.service";
import GameService, {
  GameNotFoundError,
  CreateGameResponse,
  UpdatedGameResponse,
  SanitizedGame,
  GameRecord,
  isGameFinished,
} from "../../services/game.service";
import UserService from "../../services/user.service";
import GameRewardsService, {
  GameCompletionResult,
} from "../../services/gameRewards.service";
import TowerService from "../../services/tower.service";
import EventMechanicService from "../../services/eventMechanic.service";
import { initializeBattleMechanics } from "../../game-engine/battleMechanics";
import SagaBattleService from "../../services/sagaBattle.service";
import { BaseGameEvent } from "../../game-engine/game-events";
import { sanitizeGameStateForPlayer } from "../../utils/sanitize";
import {
  buildTutorialGameState,
  buildTutorialGameStateV2,
  getTutorialAIMove,
} from "../../game-engine/tutorial.data";
import { resolveAIDifficulty } from "../../game-engine/ai.difficulty";
import { DECK_CONFIG } from "../../config/constants";
import ChallengeService from "../../services/challenge.service";
import {
  isUserInAnyMatchmakingQueue,
  QUEUE_CONFLICT_MESSAGE,
  QUEUE_CONFLICT_CODE,
} from "../../services/queueGuard.service";
import { spendEmberForGame } from "../../services/ember.service";
import FeatureFlagService from "../../services/featureFlag.service";
import {
  isBotGameTurnExpired,
  stampBotTurnDeadline,
} from "../../services/rankedDraftBot.service";
import CardBackModel from "../../models/cardBack.model";

// Initialize ability registry
// AbilityRegistry.initialize();

// Define a constant UUID for the AI player and EXPORT it
export const AI_PLAYER_ID = "00000000-0000-0000-0000-000000000000";

// Gates "autoplay": letting a player hand their own solo turn to the AI engine.
// Off by default; with it off, the AI-action endpoint behaves exactly as it did
// before autoplay existed (AI seat only).
export const SOLO_AUTOPLAY_FLAG = "solo-autoplay";

class GameController {
  constructor() {
    this.startSoloGame = this.startSoloGame.bind(this);
    this.startTutorialGame = this.startTutorialGame.bind(this);
    this.getGame = this.getGame.bind(this);
    this.submitAction = this.submitAction.bind(this);
    this.submitAIAction = this.submitAIAction.bind(this);
  }

  /**
   * Start a new solo game against AI
   */
  async startSoloGame(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user?.user_id;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      if (ChallengeService.hasActiveChallengeLock(userId)) {
        res.status(409).json({
          error:
            "You have a pending challenge. Cancel it before starting another game.",
        });
        return;
      }

      if (isUserInAnyMatchmakingQueue(userId)) {
        res.status(409).json({
          error: QUEUE_CONFLICT_MESSAGE,
          code: QUEUE_CONFLICT_CODE,
        });
        return;
      }

      // `eventId` is optional and additive: omitted (every existing client) it
      // starts an ordinary solo game, exactly as before.
      const {
        deckId,
        aiDeckId: requestedAiDeckId,
        eventId: requestedEventId,
      } = req.body;
      if (!deckId) {
        res.status(400).json({ error: "Deck ID is required" });
        return;
      }

      // 1. Validate user's deck and get card instances
      const playerDeck: any = await DeckService.validateUserDeck(
        deckId,
        userId
      ); // Throws on error
      const playerCardInstanceIds = await DeckService.getDeckCardInstances(
        deckId
      );

      if (playerCardInstanceIds.length !== DECK_CONFIG.DECK_SIZE) {
        const missingCount =
          DECK_CONFIG.DECK_SIZE - playerCardInstanceIds.length;
        const message =
          missingCount > 0
            ? `Your deck is missing ${missingCount} card${
                missingCount === 1 ? "" : "s"
              }. Decks must contain exactly ${DECK_CONFIG.DECK_SIZE} cards to start a game (your deck currently has ${playerCardInstanceIds.length}).`
            : `Your deck has too many cards. Decks must contain exactly ${DECK_CONFIG.DECK_SIZE} cards to start a game (your deck currently has ${playerCardInstanceIds.length}).`;
        res.status(400).json({ error: message });
        return;
      }

      // Enforce the deck power budget for the player deck (AI deck is exempt).
      try {
        await DeckService.assertDeckWithinBudget(deckId, playerDeck?.name);
      } catch (budgetError: any) {
        if (budgetError instanceof DeckBudgetError) {
          res.status(400).json({ error: budgetError.message });
          return;
        }
        throw budgetError;
      }

      // 2. Determine and prepare AI deck (balanced by average power level)
      let aiDeckIdToUse = requestedAiDeckId;
      if (!aiDeckIdToUse) {
        const playerAvgPower = await DeckService.getDeckAveragePower(deckId);
        if (playerAvgPower !== null) {
          aiDeckIdToUse = await DeckService.getBalancedAIDeckId(playerAvgPower);
        } else {
          aiDeckIdToUse = await DeckService.getRandomAIDeckId();
        }
        if (!aiDeckIdToUse) {
          res.status(500).json({ error: "No AI decks available" });
          return;
        }
      } else {
        await DeckService.validateAIDeck(aiDeckIdToUse); // Throws on error
      }

      let aiCardInstanceIds = await DeckService.getDeckCardInstances(
        aiDeckIdToUse
      );
      if (aiCardInstanceIds.length === 0) {
        // Fallback to creating AI card copies
        aiCardInstanceIds = await DeckService.createAICardCopies(
          playerCardInstanceIds
        );
      }

      // 3. Initialize game state
      const initialGameState = await GameLogic.initializeGame(
        playerCardInstanceIds,
        aiCardInstanceIds,
        userId
      );

      // Randomly choose starting player
      const startingPlayerId = Math.random() < 0.5 ? userId : AI_PLAYER_ID;
      initialGameState.current_player_id = startingPlayerId;

      // 4. Attach deck effects based on mythology composition
      const [
        playerDeckEffect,
        aiDeckEffect,
        opponentMythology,
        playerCardBack,
        aiCardBack,
      ] = await Promise.all([
          DeckService.getDeckEffect(deckId),
          DeckService.getDeckEffect(aiDeckIdToUse),
          DeckService.getDeckDominantMythology(aiDeckIdToUse),
          CardBackModel.resolveEquippedBackForDeck(deckId),
          CardBackModel.resolveEquippedBackForDeck(aiDeckIdToUse),
        ]);

      // Each side's equipped card back, so board flips show the correct back.
      // Null (no back equipped) leaves the client on its default asset.
      initialGameState.player1.equipped_card_back = playerCardBack;
      initialGameState.player2.equipped_card_back = aiCardBack;

      if (playerDeckEffect) {
        initialGameState.player1.deck_effect = playerDeckEffect;
        initialGameState.player1.deck_effect_state = { last_triggered_round: 0 };
      }
      if (aiDeckEffect) {
        initialGameState.player2.deck_effect = aiDeckEffect;
        initialGameState.player2.deck_effect_state = { last_triggered_round: 0 };
      }

      // AI auto-commits its mulligan at game creation (player2 is always AI in solo).
      const aiReplacedIds = (await chooseOpening(initialGameState, AI_PLAYER_ID));
      const aiMulliganResult = applyPlayerMulligan(
        initialGameState,
        AI_PLAYER_ID,
        aiReplacedIds,
      );
      let finalGameState = aiMulliganResult.state;
      let events: BaseGameEvent[] = [];

      const supportsMulliganUi = clientSupportsMulligan(
        getClientVersionFromHeader(req.headers)
      );
      const legacyBootstrap = bootstrapSoloMulliganForClient(
        finalGameState,
        userId,
        supportsMulliganUi
      );
      finalGameState = legacyBootstrap.state;
      events.push(...legacyBootstrap.events);
      await hydrateGameStateCards(finalGameState);

      // 5. Spend an ember, then create the game record.
      //
      // Running out of embers is not an error: the game still starts, it just
      // won't award card XP and its souls won't reach the season total. The
      // spend happens here — after every validation that can reject the request
      // — so a rejected create never costs the player an ember.
      // Resolve the event's battle mechanic, if this match was started from an
      // event's game-mode entry point. An event the user cannot currently
      // access is rejected rather than silently downgraded to a normal game,
      // so the player never gets a mode they didn't ask for.
      let eventContext:
        | { eventId: string; mechanicKey: string | null }
        | undefined;
      if (requestedEventId) {
        const resolved = await EventMechanicService.resolveForUserEvent(
          userId,
          requestedEventId
        );
        if (!resolved) {
          res.status(403).json({ error: "Event is not available" });
          return;
        }
        if (resolved.mechanics.length > 0) {
          events.push(
            ...initializeBattleMechanics(finalGameState, resolved.mechanics)
          );
        }
        eventContext = {
          eventId: resolved.event.id,
          mechanicKey: resolved.event.mechanic_key,
        };
      }

      // No explicit event: an ACTIVE event still applies its mechanic to every
      // ordinary game. No-op when no event is running.
      if (!eventContext) {
        const global = await EventMechanicService.applyGlobalMechanics(
          finalGameState,
          userId,
          "solo"
        );
        events.push(...global.events);
        eventContext = global.eventContext;
      }

      const emberFunded = await spendEmberForGame(userId);

      // The engine reads this while the game is being played (souls are tracked
      // per flip, not at completion), so the decision has to travel in the
      // state, not just the games row.
      finalGameState.ember_funded = emberFunded;

      const createdGameResponse: CreateGameResponse =
        await GameService.createGameRecord(
          userId,
          AI_PLAYER_ID,
          deckId,
          aiDeckIdToUse,
          "solo",
          finalGameState,
          undefined,
          emberFunded,
          eventContext
        );

      // game_state from createGameRecord (via DB) is a JSON string. Parse it.
      const gameStateObject =
        typeof createdGameResponse.game_state === "string"
          ? JSON.parse(createdGameResponse.game_state)
          : createdGameResponse.game_state;

      res.status(201).json({
        game_id: createdGameResponse.game_id,
        game_state: gameStateObject,
        game_status: createdGameResponse.game_status,
        ai_deck_id: aiDeckIdToUse,
        opponent_mythology: opponentMythology,
        current_user_id: userId,
        events,
        // Additive: lets the client tell the player this run earns no XP.
        ember_funded: emberFunded,
      });
    } catch (error) {
      console.error("Error creating solo game:", error);
      if (
        error instanceof DeckNotFoundError ||
        error instanceof DeckAccessError ||
        error instanceof EmptyDeckError
      ) {
        // Use specific status codes based on error type if desired, e.g., 404 for DeckNotFoundError
        res.status(400).json({ error: (error as Error).message });
      } else {
        res.status(500).json({ error: "Server error creating game" });
      }
    }
  }

  /**
   * Start a tutorial game with predetermined cards.
   *
   * Body `{ version: 2 }` opts in to the 4x4 terrain tutorial. Anything else
   * (including no body, which is what shipped clients send) builds the v1 3x3
   * tutorial their hardcoded step script expects.
   */
  async startTutorialGame(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user?.user_id;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const initialGameState =
        req.body?.version === 2
          ? await buildTutorialGameStateV2(userId)
          : await buildTutorialGameState(userId);

      const createdGameResponse: CreateGameResponse =
        await GameService.createTutorialGameRecord(
          userId,
          AI_PLAYER_ID,
          initialGameState
        );

      const gameStateObject =
        typeof createdGameResponse.game_state === "string"
          ? JSON.parse(createdGameResponse.game_state)
          : createdGameResponse.game_state;

      res.status(201).json({
        game_id: createdGameResponse.game_id,
        game_state: gameStateObject,
        game_status: createdGameResponse.game_status,
        current_user_id: userId,
        events: [],
      });
    } catch (error) {
      console.error("Error creating tutorial game:", error);
      res.status(500).json({ error: "Server error creating tutorial game" });
    }
  }

  /**
   * Get game state by ID
   */
  /**
   * The caller's current unfinished game, if any.
   *
   * Exists because the client had no server-authoritative answer to "what game
   * am I in?" — it read a localStorage key written by a socket event, so any
   * client that missed that event (disconnect, refresh, reinstall, second
   * device) believed it had no game while the row sat active in the database,
   * blocking matchmaking.
   *
   * Deliberately thin: enough to route and prompt, not a full game payload.
   * Callers fetch GET /games/:gameId once the player accepts.
   */
  async getActiveGame(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user?.user_id;
      if (!userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const game = await GameService.findActiveGameForUser(userId);
      // 200 + null rather than 404: "you have no game" is a successful answer
      // to this question, and a 404 would be indistinguishable from a missing
      // route on older deployments.
      res.status(200).json({ game: game ?? null });
    } catch (error) {
      console.error("Error fetching active game:", error);
      res.status(500).json({ error: "Failed to fetch active game" });
    }
  }

  async getGame(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user?.user_id;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const { gameId } = req.params;
      let game: SanitizedGame | null = null;

      if (req.user?.role === "admin") {
        game = await GameService.findGameForAdmin(gameId);
      } else {
        game = await GameService.findGameForUser(gameId, userId);
      }

      if (!game) {
        res.status(404).json({ error: "Game not found or access denied" });
        return;
      }

      // Hydrate any missing cards in the game state before sanitizing
      await hydrateGameStateCards(game.game_state);

      // Get opponent mythology for solo games (for theming)
      let opponentMythology: string | null = null;
      if (game.game_mode === "solo" && game.player2_deck_id) {
        opponentMythology = await DeckService.getDeckDominantMythology(
          game.player2_deck_id
        );
      }

      // Format response to match startSoloGame structure
      res.status(200).json({
        game_id: game.game_id,
        game_state: sanitizeGameStateForPlayer(game.game_state, userId),
        game_status: game.game_status,
        game_mode: game.game_mode,
        floor_number: game.floor_number ?? null,
        saga_run_id: game.saga_run_id ?? null,
        saga_node_id: game.saga_node_id ?? null,
        ai_deck_id: game.game_mode === "solo" ? game.player2_deck_id : null,
        opponent_mythology: opponentMythology,
        current_user_id: userId,
        events: [], // Initialize with empty events array since this is just a get request
      });
    } catch (error) {
      console.error("Error fetching game:", error);
      res.status(500).json({ error: "Server error fetching game" });
    }
  }

  /**
   * Submit a game action
   */
  async submitAction(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user?.user_id;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      beginAchievementMove();
      const { gameId } = req.params;
      const action: GameAction = req.body;

      // Validate the action has required fields
      if (!action.action_type) {
        res.status(400).json({ error: "Action type is required" });
        return;
      }

      // Fetch current game (raw record needed for player IDs for win conditions)
      // GameService.getRawGameRecord returns game_state as an object
      const gameRecord: GameRecord | null = await GameService.getRawGameRecord(
        gameId,
        userId
      );

      if (!gameRecord) {
        res.status(404).json({ error: "Game not found or access denied" });
        return;
      }

      if (isGameFinished(gameRecord)) {
        res.status(400).json({ error: "Game is not active" });
        return;
      }

      let currentGameState: GameState = gameRecord.game_state; // Already an object
      let expectedVersion = gameRecord.state_version;

      // Process the action based on action_type
      let updatedGameState: GameState = _.cloneDeep(currentGameState); // Start with a copy for modifications by GameLogic
      let events: BaseGameEvent[] = [];

      const supportsMulliganUi = clientSupportsMulligan(
        getClientVersionFromHeader(req.headers)
      );
      const legacyResolve = resolveLegacyMulliganBeforeAction(
        currentGameState,
        userId,
        supportsMulliganUi
      );
      if (legacyResolve.events.length > 0) {
        currentGameState = legacyResolve.state;
        updatedGameState = _.cloneDeep(currentGameState);
        events.push(...legacyResolve.events);
        const legacyWrite = await GameService.updateGameAfterAction(
          gameId,
          currentGameState,
          currentGameState.status,
          currentGameState.winner ?? null,
          expectedVersion
        );
        expectedVersion = legacyWrite.state_version;
      }

      if (
        currentGameState.status === GameStatus.MULLIGAN &&
        action.action_type !== "mulligan"
      ) {
        res.status(400).json({ error: "Game is in mulligan phase" });
        return;
      }

      // While a move is paused awaiting an interactive choice, only the matching
      // handChoice action may proceed (mirrors the socket handler guard).
      if (
        currentGameState.pending_choice &&
        action.action_type !== "handChoice"
      ) {
        res
          .status(400)
          .json({ error: "Waiting for an ability choice to resolve" });
        return;
      }

      switch (action.action_type) {
        case "placeCard":
          if (!action.user_card_instance_id || !action.position) {
            res.status(400).json({
              error: "card id and position are required for placeCard action",
            });
            return;
          }

          const placeCardResult = await GameLogic.placeCard(
            currentGameState,
            userId,
            action.user_card_instance_id,
            action.position,
            action.targetPosition
          );

          updatedGameState = placeCardResult.state;
          events.push(...placeCardResult.events);
          break;

        case "endTurn":
          // Validate that it's the player's turn for endTurn action
          if (currentGameState.current_player_id !== userId) {
            res.status(400).json({ error: "Not your turn" });
            return;
          }

          const endTurnResult = await GameLogic.endTurn(
            currentGameState,
            userId
          );
          updatedGameState = endTurnResult.state;
          events.push(...endTurnResult.events);
          break;

        case "surrender":
          // Surrender is allowed regardless of whose turn it is
          updatedGameState = await GameLogic.surrender(
            currentGameState,
            userId
          );
          break;

        case "forcePass":
          // Validate it is the player's turn
          if (currentGameState.current_player_id !== userId) {
            res.status(400).json({ error: "Not your turn" });
            return;
          }

          const forcePassResult = await GameLogic.forcePass(
            currentGameState,
            userId
          );
          updatedGameState = forcePassResult.state;
          events.push(...forcePassResult.events);
          break;

        case "mulligan": {
          if (currentGameState.status !== GameStatus.MULLIGAN) {
            res.status(400).json({ error: "Mulligan phase has ended" });
            return;
          }
          const replaced: string[] =
            (action as any).replaced_card_instance_ids ?? [];
          if (!Array.isArray(replaced) || replaced.length > MAX_MULLIGAN_REPLACEMENTS) {
            res.status(400).json({
              error: `replaced_card_instance_ids must be an array of at most ${MAX_MULLIGAN_REPLACEMENTS} ids`,
            });
            return;
          }
          const mulliganResult = applyPlayerMulligan(currentGameState, userId, replaced);
          updatedGameState = mulliganResult.state;
          events.push(...mulliganResult.events);
          const finalizeResult = finalizeMulliganIfReady(updatedGameState);
          updatedGameState = finalizeResult.state;
          break;
        }

        case "handChoice": {
          // Resolve an interactive reveal-hand pause (single-player HTTP path).
          // The engine method is shared with the socket path.
          const pending = currentGameState.pending_choice;
          const chosenCardIds = ((action as any).chosen_card_ids ??
            []) as string[];

          if (!pending || pending.type !== "reveal_hand_select") {
            res.status(400).json({ error: "No pending choice to resolve" });
            return;
          }
          if (userId !== pending.chooser_id) {
            res.status(400).json({ error: "Not your choice to make" });
            return;
          }
          const uniqueChosen = [...new Set(chosenCardIds)];
          if (
            uniqueChosen.length !== pending.select_count ||
            !uniqueChosen.every((id) =>
              pending.choosable_card_ids.includes(id)
            )
          ) {
            res.status(400).json({ error: "Invalid chosen_card_ids" });
            return;
          }

          const choiceResult = await GameLogic.resolveHandChoice(
            currentGameState,
            uniqueChosen
          );
          updatedGameState = choiceResult.state;
          events.push(...choiceResult.events);
          break;
        }

        default:
          res.status(400).json({ error: "Invalid action type" });
          return;
      }

      stampBotTurnDeadline(updatedGameState, events);

      // Hydrate any missing cards that were drawn during ability execution
      // Skip for tutorial games since all cards are pre-cached synthetic data
      const isSubmitTutorial = !!gameRecord.is_tutorial;
      if (!isSubmitTutorial) {
        await hydrateGameStateCards(updatedGameState);
      }

      let winner_id_for_db: string | null = updatedGameState.winner || null;
      let new_game_status_for_db: GameStatus = updatedGameState.status;
      let gameCompletionResult: GameCompletionResult | null = null;
      let towerCompletion: any = null;
      let sagaCompletion: Awaited<
        ReturnType<typeof SagaBattleService.processBattleCompletion>
      > | null = null;

      // Persist final status/winner before reward processing:
      // processTowerCompletion validates game_status and winner_id against
      // the DB row, so the completed state must already be written.
      const updatedGameResponse: UpdatedGameResponse =
        await GameService.updateGameAfterAction(
          gameId,
          updatedGameState,
          new_game_status_for_db,
          winner_id_for_db,
          expectedVersion
        );

      // Skip rewards entirely for tutorial games
      const isSagaGame = !!gameRecord.saga_run_id;
      const isTowerGame =
        gameRecord.floor_number != null && !isSagaGame;
      if (new_game_status_for_db === GameStatus.COMPLETED && !isSubmitTutorial) {
        try {
          if (isSagaGame) {
            const won = winner_id_for_db === userId;
            sagaCompletion = await SagaBattleService.processBattleCompletion(
              userId,
              gameId,
              won
            );
            // Saga bypasses processGameCompletion, which is the only other
            // place achievement events are fired. Without this, no achievement
            // tracks in saga mode. Never throws.
            await GameRewardsService.processSagaAchievements(
              userId,
              updatedGameState,
              winner_id_for_db
            );
            gameCompletionResult = {
              game_result: {
                winner: winner_id_for_db,
                final_scores: {
                  player1: updatedGameState.player1.score,
                  player2: updatedGameState.player2.score,
                },
                game_duration_seconds: 0,
              },
              rewards: {
                currency: { gems: 0 },
                card_xp_rewards: [],
              },
              updated_currencies: { gems: 0, total_xp: 0 },
            };
          } else {
          const [gameRewardsResult, floorNumber] = await Promise.all([
            GameRewardsService.processGameCompletion(
              userId,
              updatedGameState,
              gameRecord.game_mode as "solo" | "pvp",
              new Date(gameRecord.created_at),
              gameRecord.player1_id,
              gameRecord.player2_id,
              gameRecord.player1_deck_id!,
              gameId,
              false,
              gameRecord.game_mode === "solo" ? gameRecord.player2_deck_id ?? undefined : undefined,
              isTowerGame
            ),
            GameService.getGameFloorNumber(gameId),
          ]);

          gameCompletionResult = gameRewardsResult;

          if (floorNumber !== null && gameCompletionResult) {
            try {
              towerCompletion = await TowerService.processTowerCompletion(
                userId,
                floorNumber,
                gameId
              );
            } catch (error) {
              console.error("Error processing tower completion:", error);
            }
          }
          }
        } catch (error) {
          console.error("Error processing game completion rewards:", error);
          if (
            winner_id_for_db === userId &&
            gameRecord.game_mode === "solo" &&
            !isTowerGame &&
            !isSagaGame
          ) {
            await UserService.awardCurrency(userId, 10);
          }
        }
      }

      const finalGameStateObject =
        typeof updatedGameResponse.game_state === "string"
          ? JSON.parse(updatedGameResponse.game_state)
          : updatedGameResponse.game_state;

      // Merge/space consecutive power-change floaters so their floating text
      // doesn't flood a tile in one frame (client paces by delayAfterMs).
      events = prepareBattleResponse(events);

      const response: any = {
        game_id: updatedGameResponse.game_id,
        game_state: finalGameStateObject,
        game_status: updatedGameResponse.game_status,
        winner_id: updatedGameResponse.winner_id,
        events,
        ...battleExtras(
          events,
          finalGameStateObject,
          userId,
          req.query?.vfxVersion === "1"
        ),
      };

      if (sagaCompletion) {
        response.saga_completion = sagaCompletion;
      }

      if (isSubmitTutorial && new_game_status_for_db === GameStatus.COMPLETED) {
        response.game_result = {
          winner: winner_id_for_db,
          final_scores: {
            player1: updatedGameState.player1.score,
            player2: updatedGameState.player2.score,
          },
          game_duration_seconds: 0,
        };
        response.rewards = {
          currency: { gems: 0 },
          card_xp_rewards: [],
        };
        response.updated_currencies = { gems: 0, total_xp: 0 };
      } else if (gameCompletionResult) {
        response.game_result = gameCompletionResult.game_result;
        response.rewards = gameCompletionResult.rewards;
        response.updated_currencies = gameCompletionResult.updated_currencies;
        if (gameCompletionResult.ranked_bot) {
          response.ranked_bot = gameCompletionResult.ranked_bot;
        }

        if (towerCompletion && towerCompletion.won) {
          if (towerCompletion.rewards_earned) {
            if (towerCompletion.rewards_earned.reward_gems) {
              response.rewards.currency.gems =
                (response.rewards.currency.gems || 0) +
                towerCompletion.rewards_earned.reward_gems;
            }
          }

          response.tower_completion = {
            floor_number: towerCompletion.floor_number,
            new_floor: towerCompletion.new_floor,
            rewards_earned: towerCompletion.rewards_earned,
            cards_awarded: towerCompletion.cards_awarded,
            generation_triggered: towerCompletion.generation_triggered,
          };
        }
      }

      res.status(200).json(response);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      console.error("Error processing game action:", error);
      // Provide more specific error messages for client validation issues
      if (error instanceof GameNotFoundError) {
        res.status(404).json({ error: (error as Error).message });
      } else if (
        error instanceof Error &&
        (error.message === "Not your turn" ||
          error.message.includes(
            "required for placeCard action"
          ) /* specific validation messages from controller */ ||
          error.message === "Invalid action type" ||
          (error.message &&
            error.message.startsWith(
              "Card with ID"
            ))) /* Example for errors from GameLogic if they become Error instances */
      ) {
        res.status(400).json({ error: error.message });
      } else {
        res.status(500).json({ error: "Server error processing action" });
      }
    }
  }

  /**
   * Submit an AI action (for solo games)
   */
  async submitAIAction(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user?.user_id;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      beginAchievementMove();
      const { gameId } = req.params;

      // Fetch current game (raw record needed for validation)
      const gameRecord: GameRecord | null = await GameService.getRawGameRecord(
        gameId,
        userId
      );

      if (!gameRecord) {
        res.status(404).json({ error: "Game not found or access denied" });
        return;
      }

      // Validate this is a solo game
      if (gameRecord.game_mode !== "solo") {
        res.status(400).json({ error: "AI actions are only for solo games" });
        return;
      }

      const currentGameState: GameState = gameRecord.game_state;

      // Determine whose turn this endpoint is being asked to play.
      //
      // Normally this is the AI seat. With the `solo-autoplay` flag on, the
      // human may also ask the AI engine to take THEIR turn for them (see
      // `isAutoplayMove` below). Anything other than these two exact ids is
      // rejected — this must stay a strict equality check, or this endpoint
      // becomes "make a move as any player in this game".
      const actingPlayerId = currentGameState.current_player_id;
      const isAiTurn = actingPlayerId === AI_PLAYER_ID;
      // Practice-bot games run the PvP turn clock: once the human's turn has
      // run out, the AI plays it for them.
      const isTimeoutMove =
        !isAiTurn && isBotGameTurnExpired(currentGameState, userId);
      const isAutoplayMove =
        !isAiTurn &&
        actingPlayerId === userId &&
        (isTimeoutMove ||
          // Never in a practice-bot game: a ranked match is played by hand.
          (!gameRecord.is_tutorial &&
            !currentGameState.ranked_bot &&
            (await FeatureFlagService.isEnabled(userId, SOLO_AUTOPLAY_FLAG))));

      if (!isAiTurn && !isAutoplayMove) {
        res.status(400).json({ error: "Not AI's turn" });
        return;
      }

      // Validate game is not in mulligan phase
      if (currentGameState.status === GameStatus.MULLIGAN) {
        res.status(400).json({ error: "Game is in mulligan phase" });
        return;
      }

      // Validate game is still active
      if (currentGameState.status !== GameStatus.ACTIVE) {
        res.status(400).json({ error: "Game is not active" });
        return;
      }

      let updatedGameState: GameState = _.cloneDeep(currentGameState);
      let events: BaseGameEvent[] = [];
      const isTutorial = !!gameRecord.is_tutorial;

      if (isTimeoutMove && currentGameState.pending_choice) {
        // The human timed out on an interactive choice (e.g. Frigg): resolve
        // it with the AI's pick, as the PvP turn timeout does.
        const chosenIds = await aiWorkerPool.chooseHandTargets(currentGameState);
        if (chosenIds.length > 0) {
          const choiceResult = await GameLogic.resolveHandChoice(
            currentGameState,
            chosenIds
          );
          updatedGameState = choiceResult.state;
          events.push(...choiceResult.events);
        } else {
          updatedGameState.pending_choice = undefined;
          const endTurnResult = await GameLogic.endTurn(
            updatedGameState,
            actingPlayerId
          );
          updatedGameState = endTurnResult.state;
          events.push(...endTurnResult.events);
        }
      } else if (isTutorial) {
        // Use scripted move for tutorial games
        const tutorialMove = getTutorialAIMove(currentGameState);

        if (tutorialMove) {
          const placeCardResult = await GameLogic.placeCard(
            currentGameState,
            AI_PLAYER_ID,
            tutorialMove.cardId,
            tutorialMove.position
          );
          updatedGameState = placeCardResult.state;
          events.push(...placeCardResult.events);
        } else if (
          !validators.canPlayerPlay(
            validators.getPlayer(currentGameState, AI_PLAYER_ID)
          )
        ) {
          // Out of cards — force-pass so the both-passed end-game path can fire
          const forcePassResult = await GameLogic.forcePass(
            currentGameState,
            AI_PLAYER_ID
          );
          updatedGameState = forcePassResult.state;
          events.push(...forcePassResult.events);
        } else {
          // No scripted move for this turn — game should be ending
          const endTurnResult = await GameLogic.endTurn(
            currentGameState,
            AI_PLAYER_ID
          );
          updatedGameState = endTurnResult.state;
          events.push(...endTurnResult.events);
        }
      } else {
        // Normal AI move calculation
        const aiDifficulty = resolveAIDifficulty({
          isTimeoutFallback: isTimeoutMove,
          isTowerGame:
            gameRecord.floor_number != null && !gameRecord.saga_run_id,
          floorNumber: gameRecord.floor_number ?? null,
          sagaAiProfile: currentGameState.saga_context?.ai_profile,
        });
        let aiMove = await aiWorkerPool.makeAIMove(
          _.cloneDeep(currentGameState),
          aiDifficulty,
          actingPlayerId
        );
        // Saga scripts a forced AI opening play. This is AI-seat-only flavour:
        // it must never hijack a human's autoplayed turn.
        const forcedOpeningCardId = isAutoplayMove
          ? undefined
          : currentGameState.saga_context?.forced_ai_opening_card_instance_id;
        const shouldForceOpeningPlay =
          !!forcedOpeningCardId &&
          !!currentGameState.saga_context?.ai_opening_play_pending;
        if (shouldForceOpeningPlay && forcedOpeningCardId) {
          const aiPlayer = validators.getPlayer(currentGameState, AI_PLAYER_ID);
          if (aiPlayer.hand.includes(forcedOpeningCardId)) {
            const forcedState = _.cloneDeep(currentGameState);
            const forcedStateAiPlayer = validators.getPlayer(forcedState, AI_PLAYER_ID);
            forcedStateAiPlayer.hand = [forcedOpeningCardId];
            const forcedMove = await aiWorkerPool.makeAIMove(
              forcedState,
              aiDifficulty,
              actingPlayerId
            );
            if (forcedMove) {
              aiMove = forcedMove;
            }
          }
        }

        if (aiMove) {
          await hydrateGameStateCards(currentGameState);
          const placeCardResult = await GameLogic.placeCard(
            currentGameState,
            actingPlayerId,
            aiMove.user_card_instance_id,
            aiMove.position,
            aiMove.targetPosition
          );
          updatedGameState = placeCardResult.state;
          events.push(...placeCardResult.events);

          // If the AI played an interactive reveal-hand ability (e.g. Frigg), it
          // can't make a follow-up choice — resolve it inline with the AI's own
          // pick so the move completes instead of leaving the game paused.
          if (updatedGameState.pending_choice) {
            const chosenIds = await aiWorkerPool.chooseHandTargets(updatedGameState);
            if (chosenIds.length > 0) {
              const choiceResult = await GameLogic.resolveHandChoice(
                updatedGameState,
                chosenIds
              );
              updatedGameState = choiceResult.state;
              events.push(...choiceResult.events);
            } else {
              updatedGameState.pending_choice = undefined;
            }
          }

          if (updatedGameState.saga_context?.ai_opening_play_pending) {
            updatedGameState.saga_context.ai_opening_play_pending = false;
          }
        } else {
          const aiPlayer = validators.getPlayer(
            currentGameState,
            actingPlayerId
          );

          if (!validators.canPlayerPlay(aiPlayer)) {
            // No cards left — force-pass the turn
            const forcePassResult = await GameLogic.forcePass(
              currentGameState,
              actingPlayerId
            );
            updatedGameState = forcePassResult.state;
            events.push(...forcePassResult.events);
            if (updatedGameState.saga_context?.ai_opening_play_pending) {
              updatedGameState.saga_context.ai_opening_play_pending = false;
            }
          } else {
            const endTurnResult = await GameLogic.endTurn(
              currentGameState,
              actingPlayerId
            );
            updatedGameState = endTurnResult.state;
            events.push(...endTurnResult.events);
            if (updatedGameState.saga_context?.ai_opening_play_pending) {
              updatedGameState.saga_context.ai_opening_play_pending = false;
            }

            const aiPlayerAfter = validators.getPlayer(
              updatedGameState,
              actingPlayerId
            );

            if (
              validators.shouldDrawCard(
                aiPlayerAfter,
                updatedGameState.max_cards_in_hand
              )
            ) {
              const drawCardResult = await GameLogic.drawCard(
                updatedGameState,
                actingPlayerId
              );
              updatedGameState = drawCardResult.state;
              events.push(...drawCardResult.events);
            }
          }
        }
      }

      stampBotTurnDeadline(updatedGameState, events);

      // Hydrate any missing cards (no-op for tutorial since all cards are pre-cached)
      if (!isTutorial) {
        await hydrateGameStateCards(updatedGameState);
      }

      let winner_id_for_db: string | null = updatedGameState.winner || null;
      let new_game_status_for_db: GameStatus = updatedGameState.status;
      let gameCompletionResult: GameCompletionResult | null = null;
      let towerCompletionAI: any = null;
      let sagaCompletionAI: Awaited<
        ReturnType<typeof SagaBattleService.processBattleCompletion>
      > | null = null;

      // Persist final status/winner before reward processing:
      // processTowerCompletion validates game_status and winner_id against
      // the DB row, so the completed state must already be written.
      const updatedGameResponse: UpdatedGameResponse =
        await GameService.updateGameAfterAction(
          gameId,
          updatedGameState,
          new_game_status_for_db,
          winner_id_for_db,
          gameRecord.state_version
        );

      const isSagaGameAI = !!gameRecord.saga_run_id;
      const isTowerGameAI =
        gameRecord.floor_number != null && !isSagaGameAI;
      if (
        new_game_status_for_db === GameStatus.COMPLETED &&
        !isTutorial
      ) {
        try {
          if (isSagaGameAI) {
            const wonAI = winner_id_for_db === userId;
            sagaCompletionAI =
              await SagaBattleService.processBattleCompletion(
                userId,
                gameId,
                wonAI
              );
            // See the matching call in the other saga branch above.
            await GameRewardsService.processSagaAchievements(
              userId,
              updatedGameState,
              winner_id_for_db
            );
            gameCompletionResult = {
              game_result: {
                winner: winner_id_for_db,
                final_scores: {
                  player1: updatedGameState.player1.score,
                  player2: updatedGameState.player2.score,
                },
                game_duration_seconds: 0,
              },
              rewards: {
                currency: { gems: 0 },
                card_xp_rewards: [],
              },
              updated_currencies: { gems: 0, total_xp: 0 },
            };
          } else {
          // floor_number is already on the raw game record fetched above;
          // no need for a separate getGameFloorNumber query.
          const floorNumberAI = gameRecord.floor_number ?? null;
          gameCompletionResult =
            await GameRewardsService.processGameCompletion(
              userId,
              updatedGameState,
              gameRecord.game_mode as "solo" | "pvp",
              new Date(gameRecord.created_at),
              gameRecord.player1_id,
              gameRecord.player2_id,
              gameRecord.player1_deck_id!,
              gameId,
              false,
              gameRecord.game_mode === "solo" ? gameRecord.player2_deck_id ?? undefined : undefined,
              isTowerGameAI
            );

          if (floorNumberAI !== null && gameCompletionResult) {
            try {
              towerCompletionAI = await TowerService.processTowerCompletion(
                userId,
                floorNumberAI,
                gameId
              );
            } catch (error) {
              console.error("Error processing tower completion:", error);
            }
          }
          }
        } catch (error) {
          console.error("Error processing game completion rewards:", error);
          if (
            winner_id_for_db === userId &&
            gameRecord.game_mode === "solo" &&
            !isTowerGameAI &&
            !isSagaGameAI
          ) {
            await UserService.awardCurrency(userId, 10);
          }
        }
      }

      const finalGameStateObject =
        typeof updatedGameResponse.game_state === "string"
          ? JSON.parse(updatedGameResponse.game_state)
          : updatedGameResponse.game_state;

      // Merge/space consecutive power-change floaters so their floating text
      // doesn't flood a tile in one frame (client paces by delayAfterMs).
      events = prepareBattleResponse(events);

      const response: any = {
        game_id: updatedGameResponse.game_id,
        game_state: finalGameStateObject,
        game_status: updatedGameResponse.game_status,
        winner_id: updatedGameResponse.winner_id,
        events,
        ...battleExtras(
          events,
          finalGameStateObject,
          userId,
          req.query?.vfxVersion === "1"
        ),
      };

      if (sagaCompletionAI) {
        response.saga_completion = sagaCompletionAI;
      }

      if (isTutorial && new_game_status_for_db === GameStatus.COMPLETED) {
        response.game_result = {
          winner: winner_id_for_db,
          final_scores: {
            player1: updatedGameState.player1.score,
            player2: updatedGameState.player2.score,
          },
          game_duration_seconds: 0,
        };
        response.rewards = {
          currency: { gems: 0 },
          card_xp_rewards: [],
        };
        response.updated_currencies = { gems: 0, total_xp: 0 };
      } else if (gameCompletionResult) {
        response.game_result = gameCompletionResult.game_result;
        response.rewards = gameCompletionResult.rewards;
        response.updated_currencies = gameCompletionResult.updated_currencies;
        if (gameCompletionResult.ranked_bot) {
          response.ranked_bot = gameCompletionResult.ranked_bot;
        }

        if (towerCompletionAI && towerCompletionAI.won) {
          if (towerCompletionAI.rewards_earned) {
            if (towerCompletionAI.rewards_earned.reward_gems) {
              response.rewards.currency.gems =
                (response.rewards.currency.gems || 0) +
                towerCompletionAI.rewards_earned.reward_gems;
            }
          }

          response.tower_completion = {
            floor_number: towerCompletionAI.floor_number,
            new_floor: towerCompletionAI.new_floor,
            rewards_earned: towerCompletionAI.rewards_earned,
            cards_awarded: towerCompletionAI.cards_awarded,
            generation_triggered: towerCompletionAI.generation_triggered,
          };
        }
      }

      res.status(200).json(response);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      console.error("Error processing AI action:", error);
      if (error instanceof GameNotFoundError) {
        res.status(404).json({ error: (error as Error).message });
      } else if (
        error instanceof Error &&
        (error.message === "Not AI's turn" ||
          error.message === "AI actions are only for solo games" ||
          error.message === "Game is not active")
      ) {
        res.status(400).json({ error: error.message });
      } else {
        res.status(500).json({ error: "Server error processing AI action" });
      }
    }
  }
}

export default new GameController();
