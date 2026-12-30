import { BattleMechanicConfig, MechanicSfx } from "../types/battleMechanic.types";
import { validateBattleMechanics } from "./battleMechanics";

/** Legacy Ragnarok configuration keeps its defaults; new seasons opt into explicit mechanics. */
export function resolveSagaMechanics(
  seasonal: Record<string, unknown>,
  legacy: { defeats_per_destroy: number; pre_destroyed_tiles: number },
  node?: { floor: number; type: "battle" | "boss" }
): BattleMechanicConfig[] {
  let configs: BattleMechanicConfig[];
  // Per-floor override: seasonal.floors[floor][battle|boss] = BattleMechanicConfig[].
  const floors = seasonal.floors as Record<string, Record<string, unknown>> | undefined;
  const perNode = node ? floors?.[`${node.floor}`]?.[node.type] : undefined;
  if (perNode !== undefined) {
    if (!Array.isArray(perNode)) throw new Error("seasonal floor mechanics must be an array");
    configs = perNode as BattleMechanicConfig[];
  } else if (Object.prototype.hasOwnProperty.call(seasonal, "mechanics")) {
    if (!Array.isArray(seasonal.mechanics)) throw new Error("seasonal mechanics must be an array");
    configs = seasonal.mechanics as BattleMechanicConfig[];
  } else if (seasonal.id === "haunted" || seasonal.type === "haunted") {
    configs = [{ id: "haunted", tile_count: seasonal.tile_count as number }];
  } else if ((!seasonal.id && !seasonal.type) || (seasonal.id ?? seasonal.type) === "worlds_end") {
    configs = [{ id: "worlds_end", ...legacy }];
  } else {
    throw new Error(`Unknown seasonal mechanic: ${seasonal.id ?? seasonal.type}`);
  }
  validateBattleMechanics(configs);
  // Sounds are set once per season (seasonal.sfx[mechanic id]) and carried on
  // each battle's config, which the client already receives.
  const sfx = seasonal.sfx as Record<string, MechanicSfx> | undefined;
  return configs.map(config =>
    sfx?.[config.id] ? { ...config, sfx: sfx[config.id] } as BattleMechanicConfig : config);
}
