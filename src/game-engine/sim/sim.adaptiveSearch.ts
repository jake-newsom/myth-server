import { DraftValueTable, minSide, statTotal } from "../draft/draftBot";
import { MAX_MULLIGAN_REPLACEMENTS } from "../game.mulligan";
import { GameState } from "../../types/game.types";
import { GameLogic, GameStatus } from "../game.logic";
import * as validators from "../game.validators";
import { randomInt } from "../simulation.rng";
import { legalMoves, ValueNetAgent } from "./sim.searchAgent";
import {
  abilityKey,
  targetedMoves,
  distinctPlacements,
  shortlist,
  capturePriority,
} from "./sim.tactics";
import { disruptionPreference, comboPreference, guardianControl, preferCombo } from "./sim.combos";
import { buffPlan, preserveSetup } from "./sim.buffPlan";
import { SimMove } from "./sim.types";
import { StateEncoder } from "./sim.encoder";
import { ValueNet } from "./sim.valueNet";

// Canonicalize first so even a seeded search is invariant to the hidden deal.
function sample(ids: string[]) {
  const cards = [...ids].sort();
  for (let i = cards.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

function rating(state: GameState, table: DraftValueTable, id: string) {
  const card = state.hydrated_card_data_cache?.[id];
  if (!card) return 0;
  const power = card.current_power;
  const f = table.fallback;
  return (
    table.values[card.base_card_data.name.toLowerCase()] ??
    f.intercept + f.perStat * statTotal(power) + f.perMinSide * minSide(power)
  );
}

export function ratedMulligan(
  state: GameState,
  me: string,
  table: DraftValueTable
) {
  const { hand, deck } = validators.getPlayer(state, me);
  if (!deck.length) return [];
  const value = (id: string) => rating(state, table, id);
  const mean =
    [...deck].sort().reduce((sum, id) => sum + value(id), 0) / deck.length;
  return hand
    .filter((id) => value(id) < mean - 1e-9)
    .sort((a, b) => value(a) - value(b))
    .slice(0, Math.min(deck.length, MAX_MULLIGAN_REPLACEMENTS));
}

// Approximate the two weak cards typically sent to the bottom. The
// hypothetical starting hand comes from a shuffle of the unseen pool.
function afterMulligan(
  state: GameState,
  pool: string[],
  deckSize: number,
  table?: DraftValueTable
) {
  if (!table || deckSize < 5 || pool.length < 7) return pool;
  const bottom = new Set(
    pool
      .slice(0, 5)
      .sort((a, b) => rating(state, table, a) - rating(state, table, b))
      .slice(0, 2)
  );
  return [...sample(pool.filter((id) => !bottom.has(id))), ...bottom];
}

export function sampleWorld(
  state: GameState,
  me: string,
  remember = true,
  table?: DraftValueTable
): GameState {
  const mine = state.player1.user_id === me ? "player1" : "player2";
  const other = mine === "player1" ? "player2" : "player1";
  const opp = state[other];
  const known = remember
    ? opp.hand.filter((id) => opp.revealed_hand_ids?.includes(id)).sort()
    : [];
  const count = opp.hand.length - known.length;
  const pool = afterMulligan(
    state,
    sample([...opp.hand.filter((id) => !known.includes(id)), ...opp.deck]),
    opp.deck.length,
    table
  );
  return {
    ...state,
    [mine]: {
      ...state[mine],
      deck: afterMulligan(
        state,
        sample(state[mine].deck),
        state[mine].deck.length,
        table
      ),
    },
    [other]: {
      ...opp,
      hand: [...known, ...pool.slice(0, count)],
      deck: pool.slice(count),
    },
  };
}

// Rotate a shuffled pool through the unknown hand slots. Each individual
// hand remains uniform, while successive deals cover different threats.
export function spreadDeal(
  first: GameState,
  me: string,
  index: number
): GameState {
  const mine = first.player1.user_id === me ? "player1" : "player2";
  const other = mine === "player1" ? "player2" : "player1";
  const opp = first[other];
  const known = opp.hand.filter((id) => opp.revealed_hand_ids?.includes(id));
  const unknown = opp.hand.filter((id) => !known.includes(id));
  const pool = [...unknown, ...opp.deck];
  const offset = pool.length ? (index * unknown.length) % pool.length : 0;
  const rotated = [...pool.slice(offset), ...pool.slice(0, offset)];
  return {
    ...first,
    [mine]: { ...first[mine], deck: sample(first[mine].deck) },
    [other]: {
      ...opp,
      hand: [...known, ...rotated.slice(0, unknown.length)],
      deck: rotated.slice(unknown.length),
    },
  };
}

// Average the strongest available reply over all uniform hands, given
// one estimated value per card. Revealed cards are always available.
export function expectedReply(values: number[], slots: number, knownWorst = 1) {
  const sorted = [...values].sort((a, b) => a - b);
  let remaining = 1;
  let score = 0;
  for (const [i, value] of sorted.entries()) {
    if (value >= knownWorst || remaining === 0) break;
    const probability = (remaining * slots) / (sorted.length - i);
    score += probability * value;
    remaining -= probability;
    if (sorted.length - i === slots) break;
  }
  return score + remaining * knownWorst;
}

export interface SearchFeatures {
  disruption?: boolean;
  targets?: boolean;
  shotPair?: boolean;
  finalShot?: boolean;
  ratings?: DraftValueTable;
  margin?: boolean;
  reflect?: boolean;
  combos?: boolean;
  setup?: boolean;
  buffs?: boolean;
  fast?: boolean;
  race?: boolean;
  cross?: boolean;
  forecast?: boolean;
  weighted?: boolean;
  stableFinal?: boolean;
  replies?: boolean;
  tactics?: boolean;
  memory?: boolean;
  efficient?: boolean;
  abilities?: boolean;
  opening?: "rule" | "net" | "hybrid";
}

// Probability that a uniformly drawn hand of size k avoids all bad cards.
export function avoid(total: number, bad: number, k: number) {
  if (total - bad < k) return 0;
  let p = 1;
  for (let i = 0; i < k; i++) p *= (total - bad - i) / (total - i);
  return p;
}

const timeout = Symbol("incomplete search");

export class AdaptiveSearchAgent extends ValueNetAgent {
  constructor(
    name: string,
    net: ValueNet,
    encoder: StateEncoder,
    private readonly budgetMs = 1000,
    private readonly strength = 1,
    private readonly features: SearchFeatures = {}
  ) {
    super(name, net, encoder, 0, features.opening ?? "rule");
  }

  protected override value(state: GameState, me: string) {
    const base = super.value(state, me);
    if (!this.features.combos || state.status !== GameStatus.ACTIVE)
      return base;
    return preferCombo(base, 0.42 * guardianControl(state, me));
  }

  override async chooseMulligan(state: GameState, me: string) {
    if (this.features.setup)
      return preserveSetup(state, me, await super.chooseMulligan(state, me));
    return this.features.ratings
      ? ratedMulligan(state, me, this.features.ratings)
      : super.chooseMulligan(state, me);
  }

  // Revealing a hand makes the targets known, but not either deck's draw order.
  override async chooseHandTargets(state: GameState, me: string) {
    const pending = state.pending_choice;
    const frigg = pending && this.features.disruption &&
      abilityKey(state.hydrated_card_data_cache?.[pending.source_card_id]) === "frigg_bless";
    if ((!this.features.targets && !frigg) || !pending || pending.select_count !== 1)
      return super.chooseHandTargets(state, me);
    const deadline = Date.now() + this.budgetMs;
    const world = {
      ...state,
      player1: { ...state.player1, deck: sample(state.player1.deck) },
      player2: { ...state.player2, deck: sample(state.player2.deck) },
    };
    const fallback = await super.chooseHandTargets(world, me);
    let pick = fallback,
      best = -Infinity;
    try {
      for (const id of pending.choosable_card_ids) {
        const result = await GameLogic.resolveHandChoice(world, [id]);
        const score = await this.search(result.state, me, 1, best, 1, deadline);
        if (score > best) {
          pick = [id];
          best = score;
        }
      }
    } catch (e) {
      if (e !== timeout) throw e;
      return fallback;
    }
    return pick;
  }

  private expand(
    state: GameState,
    me: string,
    placements: SimMove[],
    shotPair = false,
    root = false
  ) {
    const unique = this.features.efficient
      ? distinctPlacements(state, me, placements)
      : placements;
    if (this.features.targets) return targetedMoves(state, unique);
    // Limit full target branching to our decision, keeping reply search affordable.
    if (root && this.features.disruption)
      return unique.flatMap((move) => {
        const id = abilityKey(state.hydrated_card_data_cache?.[move.cardId]);
        return id === "urashima_time_shift" || id === "tawara_piercing_shot"
          ? targetedMoves(state, [move])
          : [move];
      });
    if (shotPair) {
      const shots = unique.filter(
        (m) =>
          abilityKey(state.hydrated_card_data_cache?.[m.cardId]) ===
          "tawara_piercing_shot"
      );
      return unique.concat(
        targetedMoves(state, shots).filter((m) => m.targetPosition)
      );
    }
    return unique;
  }

  // On the penultimate placement, estimate each unseen card's reply once.
  // Weight the worst available result over every possible hand. Effects
  // depending on other hand cards or chance still use one sampled context.
  private async finalReplies(state: GameState, me: string, deadline: number) {
    const turn = state.current_player_id;
    if (turn === me || state.status !== GameStatus.ACTIVE) return null;
    const opp = validators.getPlayer(state, turn);
    if (!opp.hand.length || !opp.deck.length) return null;
    const known = opp.hand.filter((id) => opp.revealed_hand_ids?.includes(id));
    const pool = [...opp.hand, ...opp.deck].filter((id) => !known.includes(id));
    const slots = opp.hand.length - known.length;
    const position = legalMoves(state, turn)[0]?.position;
    if (!position) return null;
    let losses = 0,
      draws = 0,
      knownWorst = 1;
    for (const cardId of [...known, ...(slots ? pool : [])]) {
      if (Date.now() >= deadline) throw timeout;
      let world = state;
      if (!opp.hand.includes(cardId)) {
        const replace = opp.hand.find((id) => !known.includes(id))!;
        const key = state.player1.user_id === turn ? "player1" : "player2";
        world = {
          ...state,
          [key]: {
            ...opp,
            hand: opp.hand.map((id) => (id === replace ? cardId : id)),
            deck: opp.deck.map((id) => (id === cardId ? replace : id)),
          },
        };
      }
      const after = await this.play(world, turn, { cardId, position }, true);
      if (after?.status !== GameStatus.COMPLETED) return null;
      const v = this.value(after, me);
      if (known.includes(cardId)) knownWorst = Math.min(v, knownWorst);
      else if (v < 0) losses++;
      else if (v === 0) draws++;
    }
    const safe = knownWorst < 0 ? 0 : avoid(pool.length, losses, slots);
    const win = knownWorst < 1 ? 0 : avoid(pool.length, losses + draws, slots);
    return win + safe - 1;
  }

  private async weightedReply(state: GameState, me: string, deadline: number) {
    const turn = state.current_player_id;
    if (state.status !== GameStatus.ACTIVE || turn === me)
      return this.search(state, me, 1, -1, 1, deadline);
    const opp = validators.getPlayer(state, turn);
    const known = new Set(opp.revealed_hand_ids ?? []);
    const slots = opp.hand.filter((id) => !known.has(id)).length;
    if (!slots) return this.search(state, me, 1, -1, 1, deadline);
    const values = new Map<string, number>();
    const count = Math.ceil((slots + opp.deck.length) / slots);
    for (let i = 0; i < count; i++) {
      const world = i ? spreadDeal(state, me, i) : state;
      const seen = new Set(values.keys());
      for (const move of legalMoves(world, turn)) {
        if (seen.has(move.cardId)) continue;
        if (Date.now() >= deadline) throw timeout;
        const next = await this.play(world, turn, move, true);
        if (!next) continue;
        const value = this.value(next, me);
        values.set(move.cardId, Math.min(values.get(move.cardId) ?? 1, value));
      }
    }
    const unknown: number[] = [];
    let worst = 1;
    for (const [id, value] of values) {
      if (known.has(id)) worst = Math.min(worst, value);
      else unknown.push(value);
    }
    if (unknown.length !== slots + opp.deck.length)
      return this.search(state, me, 1, -1, 1, deadline);
    return expectedReply(unknown, slots, worst);
  }

  // Predict the opponent's preferred replies from their perspective, then
  // test all our follow-ups against the three highest-ranked threats.
  private async forecast(state: GameState, me: string, deadline: number) {
    const turn = state.current_player_id;
    if (state.status !== GameStatus.ACTIVE || turn === me)
      return this.search(state, me, 1, -1, 1, deadline);
    const replies = [];
    for (const move of legalMoves(state, turn)) {
      if (Date.now() >= deadline) throw timeout;
      const next = await this.play(state, turn, move, true);
      if (next) replies.push({ next, score: this.value(next, turn) });
    }
    replies.sort((a, b) => b.score - a.score);
    let worst = 1;
    for (const { next } of replies.slice(0, 3)) {
      const score = await this.search(next, me, 1, -1, worst, deadline);
      worst = Math.min(worst, score);
    }
    return replies.length ? worst : this.search(state, me, 1, -1, 1, deadline);
  }

  async chooseMove(state: GameState, me: string): Promise<SimMove | null> {
    const deadline = Date.now() + this.budgetMs;
    const placements = legalMoves(state, me);
    // Only extend this two-placement line with fully determined hands.
    const shotPair =
      !!this.features.shotPair &&
      !state.player1.deck.length &&
      !state.player2.deck.length &&
      placements.length === 2 * validators.getPlayer(state, me).hand.length;
    const moves = this.expand(state, me, placements, shotPair, true);
    if (!moves.length) return null;
    const spaces =
      placements.length / validators.getPlayer(state, me).hand.length;
    // Piercing Shot can waste a capture on a card that ordinary combat
    // already flips. Keep the automatic line and challenge it on the last tile.
    const shots =
      this.features.finalShot && !this.features.targets && !this.features.disruption && spaces === 1
        ? targetedMoves(
            state,
            moves.filter(
              (m) =>
                abilityKey(state.hydrated_card_data_cache?.[m.cardId]) ===
                "tawara_piercing_shot"
            )
          ).filter((m) => m.targetPosition)
        : [];
    if (moves.length === 1 && !shots.length) return moves[0];
    const exhausted =
      state.player1.hand.length +
        state.player2.hand.length +
        state.player1.deck.length +
        state.player2.deck.length <=
      3;
    const width =
      spaces <= 3 || (this.features.tactics && exhausted)
        ? moves.length + shots.length
        : spaces <= 8
        ? 8
        : 6;
    const hidden = state.player1.deck.length + state.player2.deck.length > 0;
    const samples = !hidden ? 1 : spaces <= 5 ? 5 : 3;
    const retryFinal =
      this.features.stableFinal &&
      spaces === 1 &&
      moves.some(
        (m) =>
          abilityKey(state.hydrated_card_data_cache?.[m.cardId]) === "loki_flip"
      );
    const weighted =
      this.features.weighted && spaces > 5 && spaces <= 12 && hidden;
    const first = sampleWorld(
      state,
      me,
      !!this.features.ratings ||
        !!weighted ||
        !!this.features.memory ||
        !!retryFinal ||
        (!!this.features.replies && spaces === 2),
      this.features.ratings
    );
    const ranked = await this.scoreMoves(first, me, moves);
    if (
      shots.length &&
      ranked.every((c) => c.next.status === GameStatus.COMPLETED)
    ) {
      const alternatives = await this.scoreMoves(first, me, shots);
      for (const c of alternatives)
        if (c.next.status === GameStatus.COMPLETED) ranked.push(c);
      // Stable sort preserves automatic actions on equal outcomes.
      ranked.sort((a, b) => this.value(b.next, me) - this.value(a.next, me));
    }
    // A lucky ability roll can tie a reliable win in the first ranking.
    // Only compare complete terminal rounds; no network evaluation required.
    if (
      retryFinal &&
      ranked.length > 1 &&
      this.strength === 1 &&
      ranked.every((c) => c.next.status === GameStatus.COMPLETED)
    ) {
      const totals = ranked.map((c) => this.value(c.next, me));
      let pick = ranked[0].move;
      for (let i = 1; i < 16; i++) {
        const world = sampleWorld(state, me, true);
        for (const [j, c] of ranked.entries()) {
          if (Date.now() >= deadline) return pick;
          const next = await this.play(world, me, c.move, true);
          if (next?.status !== GameStatus.COMPLETED) return pick;
          totals[j] += this.value(next, me);
        }
        pick = ranked[totals.indexOf(Math.max(...totals))].move;
      }
      return pick;
    }
    if (this.features.tactics) {
      const win = ranked.find(
        (c) => c.next.status === GameStatus.COMPLETED && c.next.winner === me
      );
      if (win) return win.move;
    }
    const preferences = new Map<SimMove, number>();
    const buffs = this.features.buffs && spaces > 5;
    const disruption = this.features.disruption && spaces > 3;
    if ((this.features.combos || buffs || disruption) && spaces > 3) {
      for (const c of ranked) {
        const bonus =
          (this.features.combos ? comboPreference(state, me, c.move) : 0) +
          (disruption ? disruptionPreference(first, c.next, me, c.move) : 0) +
          (buffs ? buffPlan(first, c.next, me, c.move) : 0);
        if (bonus) preferences.set(c.move, bonus);
      }
      if (preferences.size)
        ranked.sort(
          (a, b) =>
            preferCombo(b.v, preferences.get(b.move) ?? 0) -
            preferCombo(a.v, preferences.get(a.move) ?? 0)
        );
    }
    const forecast = this.features.forecast && spaces > 5 && spaces <= 12;
    // Reserve three slots for moves that leave the opponent with their
    // lowest evaluations. Use only the sampled deal, never the real hand.
    if (this.features.cross && spaces > 5 && spaces <= 12) {
      const other =
        first.player1.user_id === me ? first.player2 : first.player1;
      const threats = ranked
        .map((c) => ({ c, v: this.value(c.next, other.user_id) }))
        .sort((a, b) => a.v - b.v)
        .slice(0, 3);
      const unique = new Set([
        ...ranked.slice(0, 3),
        ...threats.map((t) => t.c),
        ...ranked,
      ]);
      ranked.splice(0, ranked.length, ...unique);
    }
    const candidates = shortlist(
      first,
      me,
      ranked,
      forecast ? 3 : width,
      !!this.features.tactics,
      !!this.features.abilities
    );
    if (!candidates.length) return null;
    if (this.strength < 1 && randomInt(1000) >= this.strength * 1000) {
      return candidates[randomInt(Math.min(4, candidates.length))].move;
    }
    let best = candidates[0].move;
    if (candidates.length === 1) return best;

    // Reuse root placements across depths. Never compare candidates averaged
    // over different numbers of deals, or a partial iteration against a full one.
    // Only cache deterministic leaf evaluations within this decision. Never
    // skip a randomized engine transition or reuse alpha/beta bounds as values.
    const cache = this.features.efficient
      ? new Map<string, number>()
      : undefined;
    const worlds = [candidates.map((c) => c.next)];
    const depths =
      spaces <= 3
        ? [spaces]
        : spaces <= 5
        ? this.features.efficient && spaces === 5
          ? [2, 3, 4, 5]
          : [2, 3, spaces]
        : [2];
    try {
      if (this.features.race && spaces > 5 && hidden) {
        // Retain the best four, then three, then two. Every survivor has
        // an exact total over the same deals. A fail-low can only eliminate
        // a challenger when enough completed scores already dominate it.
        let active = candidates.map(({ move, next }) => ({
          move,
          next,
          total: 0,
        }));
        for (const [round, keep] of [4, 3, 2, 2, 1].entries()) {
          const world = round === 0 ? first : sampleWorld(state, me, false);
          const leaders: typeof active = [];
          for (const c of active) {
            if (Date.now() >= deadline) throw timeout;
            const next =
              world === first
                ? c.next
                : await this.play(world, me, c.move, true);
            if (!next) return best;
            const alpha =
              leaders.length < keep ? -1 : leaders[keep - 1].total - c.total;
            if (alpha >= 1) continue;
            const score = await this.search(
              next,
              me,
              1,
              Math.max(-1, alpha),
              1,
              deadline
            );
            if (leaders.length >= keep && score <= alpha) continue;
            leaders.push({ ...c, total: c.total + score });
            leaders.sort((a, b) => b.total - a.total);
            if (leaders.length > keep) leaders.pop();
          }
          best = leaders[0].move;
          active = leaders;
          if (active.length === 1) break;
        }
        return best;
      }
      if (weighted) {
        let high = -Infinity;
        let pick = best;
        for (const c of candidates) {
          const score = await this.weightedReply(c.next, me, deadline);
          if (score > high) {
            high = score;
            pick = c.move;
          }
        }
        return pick;
      }
      if (this.features.replies && spaces === 2 && hidden) {
        let high = -Infinity,
          pick = best;
        for (const c of candidates) {
          const score = await this.finalReplies(c.next, me, deadline);
          if (score === null) {
            high = -Infinity;
            break;
          }
          if (score > high) {
            high = score;
            pick = c.move;
          }
        }
        if (high !== -Infinity) return pick;
      }
      for (const depth of depths) {
        // Avoid starting a deeper iteration that is unlikely to finish.
        if (
          this.features.efficient &&
          depth > 2 &&
          depth !== depths[0] &&
          deadline - Date.now() < this.budgetMs / 2
        )
          break;
        const totals = candidates.map(() => 0);
        // Reserve extra comparisons for near-ties. All candidates must
        // receive exact scores until the final possible deal.
        const extend = this.features.memory && hidden && depth === depths[0];
        const limit = extend ? samples + 2 : samples;
        for (let i = 0; i < limit; i++) {
          if (!worlds[i]) {
            const world = sampleWorld(
              state,
              me,
              !!this.features.memory || !!this.features.ratings,
              this.features.ratings
            );
            const row: GameState[] = [];
            for (const { move } of candidates) {
              if (Date.now() >= deadline) throw timeout;
              const next = await this.play(world, me, move, true);
              if (!next) return best;
              row.push(next);
            }
            worlds.push(row);
          }
          let high = -Infinity;
          let pick = best;
          for (const [j, next] of worlds[i].entries()) {
            // On the final deal only, a fail-low cannot change the winner.
            const alpha =
              !buffs && !preferences.size && i === limit - 1
                ? high - totals[j]
                : -1;
            const estimate = forecast
              ? await this.forecast(next, me, deadline)
              : await this.search(
                  next,
                  me,
                  depth - 1,
                  alpha,
                  1,
                  deadline,
                  cache,
                  shotPair
                );
            const preference = buffs
              ? buffPlan(state, next, me, candidates[j].move) +
                (disruption ? disruptionPreference(state, next, me, candidates[j].move) : 0) +
                (this.features.combos
                  ? comboPreference(state, me, candidates[j].move)
                  : 0)
              : preferences.get(candidates[j].move) ?? 0;
            totals[j] += preferCombo(estimate, preference);
            if (totals[j] > high) {
              high = totals[j];
              pick = candidates[j].move;
            }
            if (high === i + 1 && i === limit - 1) break;
          }
          if (depth === depths[0] || i === limit - 1) best = pick;
          if (extend && i === samples - 1) {
            const [first, second] = [...totals].sort((a, b) => b - a);
            if (first - second > 0.05 * samples) break;
          }
          if (this.features.efficient && depth === 2 && i === 1 && spaces > 5) {
            const [first, second] = [...totals].sort((a, b) => b - a);
            if (first - second > 1.2) break;
          }
        }
      }
    } catch (error) {
      if (error !== timeout) throw error;
    }
    return best;
  }

  protected async search(
    state: GameState,
    me: string,
    depth: number,
    alpha: number,
    beta: number,
    deadline: number,
    cache?: Map<string, number>,
    shotPair = false
  ): Promise<number> {
    if (state.status !== GameStatus.ACTIVE) return this.value(state, me);
    if (Date.now() >= deadline) throw timeout;
    const turn = state.current_player_id;
    if (!validators.canPlayerPlay(validators.getPlayer(state, turn))) {
      const pass = await GameLogic.forcePass(state, turn);
      return this.search(
        pass.state,
        me,
        depth,
        alpha,
        beta,
        deadline,
        cache,
        shotPair
      );
    }
    if (depth <= 0) {
      if (!cache || this.features.combos) return this.value(state, me);
      const encoded = this.encoder.encode(state, me);
      const key = JSON.stringify(encoded);
      const found = cache.get(key);
      if (found !== undefined) return found;
      const v = this.net.evaluate(encoded);
      if (cache.size < 2048) cache.set(key, v);
      return v;
    }
    const maximize = turn === me;
    let best = maximize ? -Infinity : Infinity;
    let moves = this.expand(state, turn, legalMoves(state, turn), shotPair);
    if (this.features.efficient && (depth > 1 || alpha > -1 || beta < 1)) {
      moves = moves
        .map((move) => ({ move, score: capturePriority(state, move, turn) }))
        .sort((a, b) => b.score - a.score)
        .map((c) => c.move);
    }
    for (const move of moves) {
      if (Date.now() >= deadline) throw timeout;
      const next = await this.play(state, turn, move, true);
      if (!next) continue;
      const value = await this.search(
        next,
        me,
        depth - 1,
        alpha,
        beta,
        deadline,
        cache,
        shotPair
      );
      if (maximize) {
        best = Math.max(best, value);
        alpha = Math.max(alpha, best);
      } else {
        best = Math.min(best, value);
        beta = Math.min(beta, best);
      }
      if (alpha >= beta) break;
    }
    return Number.isFinite(best) ? best : this.value(state, me);
  }
}
