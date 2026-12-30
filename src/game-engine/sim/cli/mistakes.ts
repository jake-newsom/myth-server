// node -r ts-node/register/transpile-only src/game-engine/sim/cli/mistakes.ts replay.json
// Array of {before, cardId, position, targetPosition?}. Analyze a saved deal
// in hindsight only. Never give the actual draws to a live agent.
import { readFileSync } from "fs";
import { deserialize } from "v8";
import { GameStatus } from "../../game.logic";
import { GameState } from "../../../types/game.types";
import { simulationContext } from "../../simulation.context";
import { withSimulationSeed } from "../../simulation.rng";
import { AdaptiveSearchAgent, sampleWorld } from "../sim.adaptiveSearch";
import { legalMoves } from "../sim.searchAgent";
import { SimMove } from "../sim.types";
import { ValueNet } from "../sim.valueNet";
import { StateEncoder } from "../sim.encoder";
import { getPlayer } from "../../game.validators";

type Entry = SimMove & {
  before: GameState;
  decisionSeed?: number;
  decisionMs?: number;
};
const same = (a: SimMove, b: SimMove) =>
  a.cardId === b.cardId &&
  a.position.x === b.position.x &&
  a.position.y === b.position.y &&
  a.targetPosition?.x === b.targetPosition?.x &&
  a.targetPosition?.y === b.targetPosition?.y &&
  a.targetPosition?.swapWith?.x === b.targetPosition?.swapWith?.x &&
  a.targetPosition?.swapWith?.y === b.targetPosition?.swapWith?.y;
class Reviewer extends AdaptiveSearchAgent {
  private estimatedLeaves = 0;

  protected override value(state: GameState, me: string) {
    if (state.status !== GameStatus.COMPLETED) this.estimatedLeaves++;
    return super.value(state, me);
  }

  async review(entry: Entry, deadline: number) {
    const s = entry.before,
      me = s.current_player_id;
    const moves = legalMoves(s, me);
    const spaces = moves.length / getPlayer(s, me).hand.length;
    const filter = process.argv.find((arg) => arg.startsWith("--spaces="));
    if (filter && spaces !== Number(filter.slice("--spaces=".length))) return;
    const middle = process.argv.includes("--mid");
    if (
      !moves.length ||
      (middle ? spaces <= 6 || s.turn_number < 5 : spaces > 6)
    )
      return;
    const seed = entry.decisionSeed ?? s.turn_number;
    const ranked = await withSimulationSeed(seed, () =>
      this.scoreMoves(sampleWorld(s, me, false), me, moves)
    );
    const describe = (m: SimMove) => [
      s.hydrated_card_data_cache![m.cardId].base_card_data.name,
      m.position.x,
      m.position.y,
    ];
    this.estimatedLeaves = 0;
    const score = (move: SimMove, floor = -1) =>
      withSimulationSeed(seed, async () => {
        const next = await this.play(s, me, move, true);
        if (!next) throw Error("Could not replay move");
        return this.search(
          next,
          me,
          middle ? 1 : spaces - 1,
          floor,
          1,
          deadline
        );
      });
    const played = await score(entry);
    let best = played,
      better: SimMove | undefined;
    let checked = 1;
    for (const { move } of ranked) {
      if (best === 1) break;
      if (same(move, entry)) continue;
      const v = await score(move, best);
      checked++;
      if (v > best) {
        best = v;
        better = move;
      }
    }
    return {
      mode: middle ? "two-ply estimate" : "remaining placements",
      turn: s.turn_number,
      decisionSeed: entry.decisionSeed,
      decisionMs: entry.decisionMs,
      me,
      played: describe(entry),
      value: played,
      better: better && describe(better),
      best,
      checked,
      spaces,
      estimatedLeaves: this.estimatedLeaves,
      alternativeSampleRank: better
        ? ranked.findIndex((c) => same(c.move, better!)) + 1
        : undefined,
    };
  }
}
async function main() {
  const file = process.argv[2],
    bytes = readFileSync(file);
  const entries: Entry[] = file.endsWith(".bin")
    ? deserialize(bytes)
    : JSON.parse(bytes.toString());
  const agent = new Reviewer(
    "review",
    ValueNet.load("content/ai/value-v8.json", true),
    new StateEncoder(JSON.parse(readFileSync("content/ai/vocab.json", "utf8")))
  );
  const deadline = Date.now() + 15000;
  for (const entry of entries.slice().reverse()) {
    try {
      const row = await agent.review(entry, deadline);
      if (row) console.log(JSON.stringify(row));
    } catch (e) {
      if (typeof e !== "symbol") throw e;
      console.log("Incomplete at turn", entry.before.turn_number);
      break;
    }
  }
}
simulationContext
  .withSimulation(main)
  .then(() => process.exit())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
