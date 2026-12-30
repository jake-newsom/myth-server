// Offline only. Each JSON input identifies a replay, turn and alternative.
// Both branches get the same deal and per-step seeds. Fixed work removes
// deadline noise. These continuations are diagnostics, not match scores.
import { readFileSync } from "fs";
import { deserialize } from "v8";
import { GameState } from "../../../types/game.types";
import { GameLogic, GameStatus } from "../../game.logic";
import { canPlayerPlay, getPlayer } from "../../game.validators";
import { simulationContext } from "../../simulation.context";
import { withSimulationSeed } from "../../simulation.rng";
import { AdaptiveSearchAgent, sampleWorld } from "../sim.adaptiveSearch";
import { StateEncoder } from "../sim.encoder";
import { ValueNet } from "../sim.valueNet";
import { legalMoves } from "../sim.searchAgent";
import { SimMove } from "../sim.types";

type Case = {
  file: string;
  turn: number;
  original?: SimMove;
  alternative: SimMove;
  seed: number;
};
type Entry = SimMove & { before: GameState };

class Continuation extends AdaptiveSearchAgent {
  private async decide(s: GameState) {
    const me = s.current_player_id;
    const world = sampleWorld(s, me, true);
    const ranked = await this.scoreMoves(world, me, legalMoves(world, me));
    const width =
      ranked.length <= 2 * getPlayer(world, me).hand.length ? ranked.length : 3;
    let best = -Infinity;
    let pick: SimMove | undefined;
    for (const { move, next } of ranked.slice(0, width)) {
      const v = await this.search(next, me, 1, best, 1, Infinity);
      if (v > best) {
        best = v;
        pick = move;
      }
    }
    if (!pick) throw Error("No legal placement");
    return pick;
  }

  async finish(start: GameState, first: SimMove, seed: number) {
    const me = start.current_player_id;
    let state = structuredClone(start);
    const line: string[] = [];
    for (let i = 0; i < 40 && state.status === GameStatus.ACTIVE; i++) {
      const turn = state.current_player_id;
      if (!canPlayerPlay(getPlayer(state, turn))) {
        state = (
          await withSimulationSeed(seed + 2 * i, () =>
            GameLogic.forcePass(state, turn)
          )
        ).state;
        continue;
      }
      const move =
        i === 0
          ? first
          : await withSimulationSeed(seed + 2 * i, () => this.decide(state));
      const next = await withSimulationSeed(seed + 2 * i + 1, () =>
        this.play(state, turn, move, true)
      );
      if (!next) throw Error("Illegal branch move");
      line.push(
        state.hydrated_card_data_cache![move.cardId].base_card_data.name +
          "@" +
          move.position.x +
          move.position.y
      );
      state = next;
    }
    if (state.status !== GameStatus.COMPLETED) throw Error("Incomplete branch");
    return {
      result: this.value(state, me),
      margin:
        getPlayer(state, me).score -
        getPlayer(
          state,
          me === state.player1.user_id
            ? state.player2.user_id
            : state.player1.user_id
        ).score,
      line,
    };
  }
}

async function main() {
  const cases: Case[] = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const agent = new Continuation(
    "branch",
    ValueNet.load("content/ai/value-v8.json", true),
    new StateEncoder(JSON.parse(readFileSync("content/ai/vocab.json", "utf8")))
  );
  for (const { file, turn, original, alternative, seed } of cases) {
    const entries: Entry[] = deserialize(readFileSync(file));
    const entry = entries.find((e) => e.before.turn_number === turn);
    if (!entry || !Number.isSafeInteger(seed))
      throw Error("Missing replay turn or seed");
    const start = entry.before;
    const reference = await agent.finish(start, original ?? entry, seed);
    const changed = await agent.finish(start, alternative, seed);
    console.log(JSON.stringify({ file, turn, seed, reference, changed }));
  }
}
simulationContext
  .withSimulation(main, 1)
  .then(() => process.exit())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
