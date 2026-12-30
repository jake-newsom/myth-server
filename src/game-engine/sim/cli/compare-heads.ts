// Compare existing model outputs on saved matches without generating games.
// Usage: node -r ts-node/register/transpile-only src/game-engine/sim/cli/compare-heads.ts .ai-sim/v86/ratings.json
import { readFileSync } from "fs";
import { deserialize } from "v8";
import { GameState } from "../../../types/game.types";
import { StateEncoder } from "../sim.encoder";
import { SimGameResult } from "../sim.types";
import { ValueNet } from "../sim.valueNet";

const encoder = new StateEncoder(
  JSON.parse(readFileSync("content/ai/vocab.json", "utf8"))
);
const heads = [false, true].map((margin) =>
  ValueNet.load("content/ai/value-v8.json", true, margin)
);
const files = process.argv.slice(2);
if (!files.length)
  throw Error("Supply match JSON files with adjacent replay directories");
for (const file of files) {
  const results: SimGameResult[] = JSON.parse(readFileSync(file, "utf8"));
  const errors = [0, 0];
  let count = 0;
  for (const [i, r] of results.entries()) {
    if (r.outcome === "error") throw Error("Invalid match at " + i);
    const replay =
      file.replace(/\.json$/, "") +
      "/" +
      r.seed +
      "-a" +
      (1 + (i % 2)) +
      ".bin";
    const entries: { before: GameState }[] = deserialize(readFileSync(replay));
    // Keep both perspectives. Correlated positions are descriptive only.
    for (const { before: s } of entries.slice(4, 12)) {
      for (const player of [s.player1, s.player2]) {
        const target =
          Math.sign(r.p1Score - r.p2Score) * (player === s.player1 ? 1 : -1);
        const e = encoder.encode(s, player.user_id);
        heads.forEach((model, k) => {
          errors[k] += (model.evaluate(e) - target) ** 2;
        });
        count++;
      }
    }
  }
  if (!count) throw Error("No midgame positions in " + file);
  console.log({
    file,
    count,
    valueMSE: errors[0] / count,
    marginMSE: errors[1] / count,
  });
}
