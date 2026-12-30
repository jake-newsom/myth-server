// Compare two-space decision outcomes after a greedy opening in saved puzzles.
// Usage: reply-check.ts <puzzles.json> [offset] [count] [candidate]
import { readFileSync } from "fs";
import { GameState, BoardPosition } from "../../../types/game.types";
import { GameLogic, GameStatus } from "../../game.logic";
import { getPlayer } from "../../game.validators";
import { simulationContext } from "../../simulation.context";
import { createAgent } from "../sim.agents";
import { legalMoves } from "../sim.searchAgent";
import { abilityKey, targetedMoves } from "../sim.tactics";
import { SimMove } from "../sim.types";
interface Puzzle {
  seed: number;
  state: GameState;
  greedyFails: boolean;
  greedy: { card: string; pos: BoardPosition };
}
const base = createAgent("v8.5");
const candidate = createAgent(process.argv[5] ?? "v8.6:replies");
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
async function worst(s: GameState, m: SimMove, seed: number) {
  const me = s.current_player_id;
  const next = await play(s, m, seed);
  const replies = targetedMoves(next, legalMoves(next, next.current_player_id));
  if (!replies.length) return null;
  let value = 1;
  for (const reply of replies) {
    const f = await play(next, reply, seed);
    if (f.status !== GameStatus.COMPLETED) return null;
    value = Math.min(value, f.winner === me ? 1 : f.winner ? -1 : 0);
  }
  return value;
}
async function main() {
  const puzzles: Puzzle[] = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const start = Number(process.argv[3] ?? 0),
    count = Math.min(40, Number(process.argv[4] ?? 20));
  let improved = 0,
    worse = 0,
    tied = 0,
    skipped = 0;
  for (const { seed, state, greedy } of puzzles
    .filter((p) => p.greedyFails)
    .filter(
      ({ state }) =>
        !process.env.SHOTS ||
        [...state.player1.hand, ...state.player2.hand].some(
          (id) =>
            abilityKey(state.hydrated_card_data_cache?.[id]) ===
            "tawara_piercing_shot"
        )
    )
    .slice(start, start + count)) {
    const cardId = getPlayer(state, state.current_player_id).hand.find(
      (id) =>
        state.hydrated_card_data_cache![id].base_card_data.name === greedy.card
    );
    if (!cardId) {
      skipped++;
      continue;
    }
    const s = await play(state, { cardId, position: greedy.pos }, seed);
    const choose = (a: typeof base) =>
      simulationContext.withSimulation(
        () => a.chooseMove(s, s.current_player_id),
        seed
      );
    const a = await choose(base),
      b = await choose(candidate);
    if (!a || !b) {
      skipped++;
      continue;
    }
    const x = await worst(s, a, seed),
      y = JSON.stringify(a) === JSON.stringify(b) ? x : await worst(s, b, seed);
    if (x === null || y === null) {
      skipped++;
      continue;
    }
    if (x !== y) console.log({ seed, a, b, x, y });
    if (x < y) improved++;
    else if (x > y) worse++;
    else tied++;
  }
  console.log({ improved, worse, tied, skipped });
}
main()
  .then(() => process.exit())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
