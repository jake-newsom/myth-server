import { readFileSync } from "fs";
import { GameState, BoardPosition } from "../../../types/game.types";
import { GameLogic, GameStatus } from "../../game.logic";
import { getPlayer } from "../../game.validators";
import { simulationContext } from "../../simulation.context";
import { createAgent } from "../sim.agents";

import { SimMove } from "../sim.types";
interface Puzzle {
  seed: number;
  state: GameState;
  greedyFails: boolean;
  greedy: { card: string; pos: BoardPosition };
  solution: { card: string; pos: BoardPosition };
}
const base = createAgent("v8.5");
const candidate = createAgent(process.env.CANDIDATE ?? "live");
const focus = process.env.FOCUS ?? "Loki";
async function play(s: GameState, m: SimMove, seed: number) {
  return simulationContext.withSimulation(async () => {
    let next = (
      await GameLogic.placeCard(
        s,
        s.current_player_id,
        m.cardId,
        m.position,
        m.targetPosition
      )
    ).state;
    if (next.pending_choice) {
      const ids = await base.chooseHandTargets(
        next,
        next.pending_choice.chooser_id
      );
      next = (await GameLogic.resolveHandChoice(next, ids)).state;
    }
    return next;
  }, seed);
}

// Compare the shipped decision path with v8.5 from the same last tile.
// The opening is the recorded solution followed by a greedy reply.
async function main() {
  const greedy = createAgent("greedy");
  let n = 0,
    changed = 0,
    saved = 0,
    lost = 0;
  for (const file of process.argv.slice(2)) {
    const puzzles: Puzzle[] = JSON.parse(readFileSync(file, "utf8"));
    for (const puzzle of puzzles) {
      if (process.env.TRAPS && !puzzle.greedyFails) continue;
      const { state, seed } = puzzle;
      const solution = process.env.TRAPS ? puzzle.greedy : puzzle.solution;
      const me = state.current_player_id;
      const name = (id: string) =>
        state.hydrated_card_data_cache![id].base_card_data.name;
      const hand = getPlayer(state, me).hand;
      if (!hand.some((id) => name(id) === focus)) continue;
      const cardId = hand.find((id) => name(id) === solution.card);
      if (!cardId) throw Error("Missing card");
      const second = await play(
        state,
        { cardId, position: solution.pos },
        seed
      );
      const reply = await simulationContext.withSimulation(
        () => greedy.chooseMove(second, second.current_player_id),
        seed + 1
      );
      if (!reply) continue;
      const last = await play(second, reply, seed + 2);
      if (
        last.current_player_id !== me ||
        !getPlayer(last, me).hand.some((id) => name(id) === focus)
      )
        continue;
      const choose = (a: typeof base) =>
        simulationContext.withSimulation(
          () => a.chooseMove(last, me),
          seed + 3
        );
      const a = await choose(base),
        b = await choose(candidate);
      if (!a || !b) throw Error("Missing final move");
      const result = async (m: SimMove) => {
        const end = await play(last, m, seed + 4);
        if (end.status !== GameStatus.COMPLETED) return null;
        return end.winner === me ? 1 : end.winner ? -1 : 0;
      };
      const x = await result(a),
        y = await result(b);
      if (x === null || y === null) continue;
      if (x !== y || a.cardId !== b.cardId) {
        changed++;
        console.log(
          seed,
          name(a.cardId),
          name(b.cardId),
          b.targetPosition,
          x,
          y
        );
      }
      saved += Number(y > x);
      lost += Number(x > y);
      if (++n === 40) break;
    }
    if (n === 40) break;
  }
  console.log({ n, changed, saved, lost });
}
main()
  .then(() => process.exit())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
