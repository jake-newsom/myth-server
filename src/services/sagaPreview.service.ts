// The only writable table in this service is saga_previews. Never create a
// real game, user inventory, reward, or a saga_runs row for a tester.
import {
  pacePowerEvents,
  type BaseGameEvent,
} from "../game-engine/game-events";
import { enrichMapWithEnemyPreviews } from "./sagaEnemyPreview.service";
import { sagaShopCards } from "./sagaShop.service";
import { randomUUID } from "crypto";
import db from "../config/db.config";
import { hydrateEnemyDeckForSaga } from "../game-engine/sagaBattle.hydration";
import { SAGA_FLOOR_BATTLE_CONFIG } from "../types/sagaBattle.types";
import { GameLogic, GameStatus } from "../game-engine/game.logic";
import { createSimGame, SIM_P1, SIM_P2 } from "../game-engine/sim/sim.game";
import { simulationContext } from "../game-engine/simulation.context";
import {
  applyPlayerMulligan,
  finalizeMulliganIfReady,
} from "../game-engine/game.mulligan";
import { initializeBattleMechanics } from "../game-engine/battleMechanics";
import { legalMoves } from "../game-engine/sim/sim.searchAgent";
import { resolveSagaMechanics } from "../game-engine/sagaBattle.configuration";
import { generateSagaNodeMap } from "./sagaMapGeneration.service";
import { SAGA_CURRENCY_REWARDS } from "./sagaCurrency.service";
import { getInstancePeriodStart } from "./sagaInstancePeriod.service";
import { supportsSaga } from "../api/middlewares/sagaAccess";
import type { GameState, AbilityTarget } from "../types/game.types";
import type { SagaMapNode, SagaNodeMapData } from "../types/sagaMap.types";
import type { SagaShopItemDefinition } from "../types/sagaShop.types";
import type { SagaSeason } from "../types/saga.types";

function check(value: unknown, message = "Preview unavailable"): asserts value {
  if (!value) throw Object.assign(new Error(message), { statusCode: 409 });
}
interface Preview {
  map: SagaNodeMapData;
  floor: number;
  available: string[];
  node?: SagaMapNode;
  battle?: GameState;
  balance: number;
  purchases: string[];
  step: number;
  losses: number;
  bossLosses: number;
  result?: string;
  rewards: string[];
  team: string;
}
type Action = {
  action?: string;
  season?: string;
  session?: string;
  step?: number;
  node?: string;
  item?: string;
  team?: string;
  card?: string;
  x?: number;
  y?: number;
  target?: AbilityTarget;
};
async function deck(id: string, bonus = 0) {
  const { rows } = await db.query(
    "SELECT user_card_instance_id FROM deck_cards WHERE deck_id=$1 ORDER BY deck_card_id",
    [id]
  );
  const ids = rows.map((r) => r.user_card_instance_id);
  const hydrated = await hydrateEnemyDeckForSaga(
    id,
    bonus ? SIM_P2 : SIM_P1,
    bonus
  );
  check(hydrated.size === 20, "Preview deck is incomplete");
  return {
    deck_id: id,
    name: id,
    source: "ai" as const,
    deck_effect: null,
    cards: ids.map((i) => hydrated.get(i)!),
  };
}
// Return animation data with this response only. Never persist event logs in the preview.
type Playback = {
  events: BaseGameEvent[];
  initial?: GameState;
  final?: GameState;
};
function snapshot<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (key, v) => (key === "sourceCard" ? undefined : v))
  );
}
async function play(
  s: Preview,
  a: Action,
  season: SagaSeason,
  playback: Playback
) {
  if (!s.battle) {
    const game = createSimGame(
      await deck(s.team),
      await deck(
        s.node!.enemy_deck_id!,
        SAGA_FLOOR_BATTLE_CONFIG[s.floor].enemy_stat_bonus
      ),
      Date.now()
    );
    let state = applyPlayerMulligan(game, SIM_P1, []).state;
    state = applyPlayerMulligan(state, SIM_P2, []).state;
    state = finalizeMulliganIfReady(state).state;
    initializeBattleMechanics(
      state,
      resolveSagaMechanics(
        season.seasonal_mechanic,
        { defeats_per_destroy: 3, pre_destroyed_tiles: 0 },
        { floor: s.floor, type: s.node!.type === "boss" ? "boss" : "battle" }
      )
    );
    if (s.floor === 3 && s.node!.type === "boss") {
      const ai = state.player2;
      const boss = [...ai.hand, ...ai.deck].find((id) =>
        state.hydrated_card_data_cache?.[id]?.base_card_data.tags?.includes(
          "boss"
        )
      );
      if (boss) {
        if (ai.deck.includes(boss))
          ai.deck[ai.deck.indexOf(boss)] = ai.hand.pop()!;
        ai.hand = [boss, ...ai.hand.filter((id) => id !== boss)];
      }
    }
    s.battle = state;
    playback.initial = snapshot(state);
  }
  let g = s.battle;
  const record = (result: { state: GameState; events: BaseGameEvent[] }) => {
    playback.events.push(...result.events);
    return result.state;
  };
  let manual = a.action === "play";
  for (let i = 0; g.status === GameStatus.ACTIVE; i++) {
    check(i < 40, "Too many automatic turns");
    const player = g.current_player_id;
    const moves = legalMoves(g, player);
    if (!moves.length) {
      g = record(await GameLogic.forcePass(g, player));
      continue;
    }
    if (player === SIM_P1 && !manual) break;
    const opener =
      s.floor === 3 && s.node!.type === "boss" && g.player2.deck.length === 15
        ? moves.find((m) =>
            g.hydrated_card_data_cache?.[
              m.cardId
            ]?.base_card_data.tags?.includes("boss")
          )
        : undefined;
    const move =
      player === SIM_P1
        ? moves.find(
            (m) =>
              m.cardId === a.card &&
              m.position.x === a.x &&
              m.position.y === a.y
          )
        : opener ?? moves[Math.floor(Math.random() * moves.length)];
    check(move, "Choose a playable tile");
    const target = player === SIM_P1 ? a.target : undefined;
    for (const point of [target, target?.swapWith]) {
      if (point === undefined) continue;
      check(
        point &&
          [point.x, point.y].every(
            (v) => Number.isInteger(v) && v >= 0 && v < 4
          ),
        "Invalid target"
      );
    }
    g = record(
      await GameLogic.placeCard(g, player, move.cardId, move.position, target)
    );
    if (g.pending_choice) {
      const ids = GameLogic.pickStrongestPendingChoiceCards(g);
      check(ids.length, "Unable to auto-resolve this choice");
      g = record(await GameLogic.resolveHandChoice(g, ids));
    }
    if (player === SIM_P1) manual = false;
  }
  // Match the live game serializer. Some effects point back to their own card.
  s.battle = snapshot(g);
  playback.events = snapshot(pacePowerEvents(playback.events));
  if (g.status !== GameStatus.ACTIVE) playback.final = s.battle;
  return g.status === GameStatus.ACTIVE ? null : g.winner === SIM_P1;
}

function finish(s: Preview, won: boolean, season: SagaSeason) {
  const n = s.node!;
  delete s.node;
  delete s.battle;
  const pay: Record<string, number> = {
    ...SAGA_CURRENCY_REWARDS,
    ...(season.seasonal_mechanic.rewards as Record<string, number>),
  };
  if (!won) {
    s.losses++;
    if (s.floor === 3 && n.type === "boss") s.bossLosses++;
    s.balance += pay.loss;
    s.result = "Defeat · retry the node";
    return;
  }
  s.result = n.type === "card_reward" ? "Card reward reached" : "Victory";
  if (n.type !== "card_reward")
    s.balance +=
      pay[
        n.type === "boss"
          ? "boss_win"
          : n.battle_difficulty === "hard"
          ? "hard_win"
          : "easy_win"
      ];
  s.map.progress.completed_node_ids.push(n.id);
  s.available = n.next_node_ids;
  if (n.type === "boss") {
    s.balance +=
      pay[s.floor === 3 ? "full_run_clear" : "floor_" + s.floor + "_clear"];
    if (s.floor === 3) {
      const rewards = season.boss_configs.floor_3 as Record<string, string>;
      s.rewards = [
        rewards.clear_title,
        ...(!s.losses ? [rewards.flawless_frame] : []),
        ...(!s.bossLosses ? [rewards.first_attempt_title] : []),
      ].filter(Boolean);
      s.result = "Saga complete";
    } else s.available = s.map.floors[s.floor++].rows[0].nodes.map((n) => n.id);
  }
}

export async function preview(
  user: string,
  version: string | undefined,
  a: Action = {}
) {
  const c = await db.getClient();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      "preview:" + user,
    ]);
    const access = await c.query(
      `SELECT 1 FROM user_feature_flags u JOIN feature_flags f USING(feature_flag_id)
      WHERE f.key='saga-preview' AND u.user_id=$1 AND u.enabled`,
      [user]
    );
    if (!access.rowCount)
      throw Object.assign(new Error("Preview not assigned"), {
        statusCode: 403,
      });
    const playback: Playback = { events: [] };
    const period = getInstancePeriodStart();
    const seasons: SagaSeason[] = (
      await c.query(
        "SELECT * FROM saga_seasons WHERE revision IS NOT NULL ORDER BY season_name"
      )
    ).rows.filter((s) => supportsSaga(s.min_app_version, version));
    const options = seasons.map((s) => ({
      id: s.season_id,
      name: s.season_name,
    }));
    const existing = (
      await c.query(
        "SELECT * FROM saga_previews WHERE user_id=$1 AND period_start=$2 FOR UPDATE",
        [user, period]
      )
    ).rows[0];
    let session = existing?.session_id;
    let state: Preview | undefined = existing?.state;
    const season = seasons.find(
      (s) =>
        s.season_id === (a.action === "choose" ? a.season : existing?.season_id)
    );
    if (a.action && a.action !== "choose")
      check(
        existing && a.session === session && a.step === state?.step,
        "Preview changed. Refresh."
      );
    if (a.action === "reset") {
      await c.query("DELETE FROM saga_previews WHERE user_id=$1", [user]);
      state = undefined;
    } else if (a.action === "choose" || a.action === "restart") {
      check(season);
      session = randomUUID();
      const map = generateSagaNodeMap(season.enemy_decks, season.theme);
      const teams = Object.values(season.enemy_decks).flat() as string[];
      state = {
        map,
        floor: 1,
        available: map.floors[0].rows[0].nodes.map((n) => n.id),
        balance: 1500,
        step: 0,
        purchases: [],
        losses: 0,
        bossLosses: 0,
        rewards: [],
        team: a.team && teams.includes(a.team) ? a.team : teams[0],
      };
    } else if (!season || existing?.revision !== season.revision) {
      check(!a.action);
      state = undefined;
    } else if (a.action) {
      check(state);
      if (a.action === "buy") {
        const item = (season.shop_items as SagaShopItemDefinition[]).find(
          (i) => i.id === a.item
        );
        check(
          item &&
            state.balance >= item.cost &&
            state.purchases.filter((i) => i === item.id).length <
              (item.max_quantity ?? 1),
          "Unavailable"
        );
        state.balance -= item.cost;
        state.purchases.push(item.id);
      } else if (a.action === "node" || a.action === "play") {
        if (a.action === "node") {
          check(!state.node && a.node && state.available.includes(a.node));
          state.node = state.map.floors[state.floor - 1].rows
            .flatMap((r) => r.nodes)
            .find((n) => n.id === a.node);
        }
        check(state.node && (a.action === "node" || state.battle));
        const won =
          state.node.type === "card_reward"
            ? true
            : await simulationContext.withSimulation(() =>
                play(state!, a, season, playback)
              );
        if (won !== null) finish(state, won, season);
      } else if (a.action === "win" || a.action === "lose") {
        check(state.node);
        finish(state, a.action === "win", season);
      } else check(false, "Unknown action");
      state.step++;
    }
    if (state && season && a.action)
      await c.query(
        `INSERT INTO saga_previews(user_id,season_id,period_start,revision,session_id,state)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id) DO UPDATE SET season_id=$2,period_start=$3,revision=$4,session_id=$5,state=$6`,
        [user, season.season_id, period, season.revision, session, state]
      );
    const teams =
      state && season
        ? (
            await c.query(
              "SELECT deck_id,name FROM decks WHERE deck_id=ANY($1) ORDER BY name",
              [Object.values(season.enemy_decks).flat()]
            )
          ).rows
        : [];
    if (state && !state.battle)
      state.map = await enrichMapWithEnemyPreviews(state.map);
    if (season && state && (a.action !== "play" || !state.battle)) {
      const items = season.shop_items as SagaShopItemDefinition[];
      const ids = items
        .map((item) => item.metadata?.card_variant_id)
        .filter((id): id is string => typeof id === "string");
      const cards = await sagaShopCards(new Set(ids));
      for (const item of items) {
        const card = cards.get(String(item.metadata?.card_variant_id));
        if (card) item.metadata = { ...item.metadata, preview_card: card };
      }
    }
    await c.query("COMMIT");
    return {
      options,
      ...(playback.events.length ? { playback } : {}),
      session: state ? session : null,
      state,
      teams,
      season: state ? season : undefined,
    };
  } catch (error) {
    await c.query("ROLLBACK");
    throw error;
  } finally {
    c.release();
  }
}
