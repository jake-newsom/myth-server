// node -r ts-node/register/transpile-only src/game-engine/sim/cli/benchmark-win2.ts [puzzles.json]
import * as fs from "fs";
import { BoardPosition, GameState } from "../../../types/game.types";
import { withSimulationSeed } from "../../simulation.rng";
import { simulationContext } from "../../simulation.context";

// Block database access before loading the engine.
require("../../../config/db.config").default.query = async () => {
  throw new Error("DB access during puzzle benchmark");
};
import { createAgent } from "../sim.agents";

interface Puzzle {
  seed: number;
  greedyFails: boolean;
  solution: { card: string; pos: BoardPosition };
  state: GameState;
}

async function main() {
  const puzzles: Puzzle[] = JSON.parse(
    fs.readFileSync(process.argv[2] ?? ".ai-sim/puzzles-win2-all.json", "utf8")
  );
  if (!puzzles.length) throw new Error("Empty puzzle set");
  // Older snapshots still draw cards. Their labels are only a reference
  // move because a sampled deal can change which moves win.
  const withDraws = puzzles.filter(
    ({ state }) => state.player1.deck.length || state.player2.deck.length
  ).length;
  console.log("Saved card and tile matches", { withDraws });
  for (const name of process.argv.length > 3
    ? process.argv.slice(3)
    : ["v8.5", "v8"]) {
    const agent = createAgent(name);
    const times: number[] = [];
    let solved = 0,
      difficult = 0,
      difficultSolved = 0;
    for (const { state, seed, greedyFails, solution } of puzzles) {
      const start = performance.now();
      const move = await withSimulationSeed(seed, () =>
        agent.chooseMove(state, state.current_player_id)
      );
      times.push(performance.now() - start);
      if (greedyFails) difficult++;
      if (
        move &&
        move.position.x === solution.pos.x &&
        move.position.y === solution.pos.y &&
        state.hydrated_card_data_cache![move.cardId].base_card_data.name ===
          solution.card
      ) {
        solved++;
        if (greedyFails) difficultSolved++;
      }
    }
    times.sort((a, b) => a - b);
    console.log(name, {
      solved,
      total: puzzles.length,
      difficultSolved,
      difficult,
      meanMs: times.reduce((a, b) => a + b, 0) / times.length,
      worstMs: times[times.length - 1],
      p95Ms: times[Math.floor(times.length * 0.95)],
    });
  }
}
simulationContext
  .withSimulation(main)
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
