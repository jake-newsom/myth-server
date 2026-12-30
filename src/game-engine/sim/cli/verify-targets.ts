// Compare lines under the same expanded rules. Only for deckless win-in-two
// fixtures without interactive hand choices. Random effects use fixed seeds.
import { readFileSync } from "fs";
import { GameState } from "../../../types/game.types";
import { simulationContext } from "../../simulation.context";
import { withSimulationSeed } from "../../simulation.rng";
require("../../../config/db.config").default.query = async () => {
  throw Error("Unexpected DB query");
};
import { GameLogic, GameStatus } from "../../game.logic";
import { getPlayer, canPlayerPlay } from "../../game.validators";
import { SimMove } from "../sim.types";
import { createAgent } from "../sim.agents";
import { targetedMoves } from "../sim.tactics";
import { legalMoves } from "../sim.searchAgent";

async function play(state: GameState, move: SimMove, seed: number) {
  return withSimulationSeed(seed, async () => {
    let next = (
      await GameLogic.placeCard(
        state,
        state.current_player_id,
        move.cardId,
        move.position,
        move.targetPosition
      )
    ).state;
    if (next.pending_choice) throw Error("Unexpected interactive ability");
    while (
      next.status === GameStatus.ACTIVE &&
      !canPlayerPlay(getPlayer(next, next.current_player_id))
    ) {
      next = (await GameLogic.forcePass(next, next.current_player_id)).state;
    }
    return next;
  });
}

async function wins(
  state: GameState,
  me: string,
  left: number,
  seed: number
): Promise<boolean> {
  if (state.status === GameStatus.COMPLETED) return state.winner === me;
  if (!left) return false;
  const turn = state.current_player_id;
  const moves = targetedMoves(state, legalMoves(state, turn));
  if (!moves.length) return false;
  for (const move of moves) {
    const after = await play(state, move, seed);
    if ((await wins(after, me, left - 1, seed + 1)) === (turn === me))
      return turn === me;
  }
  return turn !== me;
}

async function main() {
  const puzzles = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const agents = ["v8.5", "v8.6:targets"].map(createAgent);
  const results = [0, 0, 0, 0];
  for (const { state, seed } of puzzles) {
    if (state.player1.deck.length || state.player2.deck.length)
      throw Error("Expected empty decks");
    const me = state.current_player_id;
    const seen = new Map<string, boolean>();
    let bits = 0;
    for (const [index, agent] of agents.entries()) {
      const move = await withSimulationSeed(seed, () =>
        agent.chooseMove(state, me)
      );
      if (!move) throw Error("No move");
      const key = JSON.stringify(move);
      if (!seen.has(key))
        seen.set(
          key,
          await wins(await play(state, move, seed + 1), me, 2, seed + 2)
        );
      if (seen.get(key)) bits |= 1 << index;
    }
    results[bits]++;
  }
  const [neither, baselineOnly, targetsOnly, both] = results;
  console.log({ neither, baselineOnly, targetsOnly, both });
}
simulationContext
  .withSimulation(main)
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
