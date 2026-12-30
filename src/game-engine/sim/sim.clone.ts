import { GameState } from "../../types/game.types";
import { cloneDeep } from "lodash";

// Search nodes are plain data. Preserve aliasing between the hydrated cache,
// board and temporary-effect sources (including cycles). Fall back for shapes
// not used by normal game states rather than silently losing their semantics.
export function cloneSimulationState(state: GameState): GameState {
  const seen = new Map<object, unknown>();
  const unsupported = Symbol();
  function copy(value: any): any {
    if (value === null || typeof value !== "object") return value;
    const known = seen.get(value);
    if (known !== undefined) return known;
    if (Array.isArray(value)) {
      const array = new Array(value.length);
      seen.set(value, array);
      for (let i = 0; i < value.length; i++) array[i] = copy(value[i]);
      return array;
    }
    if (Object.getPrototypeOf(value) !== Object.prototype) throw unsupported;
    const out: Record<string, unknown> = {};
    seen.set(value, out);
    for (const key in value) {
      if (key === "__proto__") throw unsupported;
      if (Object.prototype.hasOwnProperty.call(value, key))
        out[key] = copy(value[key]);
    }
    return out;
  }
  try {
    return copy(state);
  } catch (error) {
    if (error !== unsupported) throw error;
    return cloneDeep(state);
  }
}
