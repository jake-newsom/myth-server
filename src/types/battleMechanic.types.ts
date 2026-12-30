/** Serializable configuration and progress, independent of game mode. */
export type BattleMechanicConfig =
  | { id: "worlds_end"; defeats_per_destroy: number; pre_destroyed_tiles?: number }
  | { id: "haunted"; tile_count: number }
  /**
   * Te Parata's maelstrom: at each round end the chosen 2x2 quadrants of a 4x4
   * board rotate one step counter-clockwise, carrying cards AND tiles (terrain,
   * wards, destroyed tiles). No combat is resolved. Quadrants: 0=TL 1=TR 2=BL
   * 3=BR. Give `quadrants` explicitly, or `quadrant_count` (1-4) to pick that
   * many at random when the battle starts (fixed for the whole battle).
   */
  | { id: "maelstrom"; quadrants?: number[]; quadrant_count?: number }
  /**
   * Namazu's fault lines: each round end, the edges telegraphed the round
   * before rupture into FAULTS (no combat across them) and new edges are
   * telegraphed. Ruptured faults are permanent for the rest of the battle.
   * `persist` is obsolete (ignored; kept so existing configs validate).
   */
  | {
      id: "fault_lines";
      faults_per_round: number;
      persist?: number;
      /** Presentation only, from the season's `sfx` (see resolveSagaMechanics). */
      sfx?: MechanicSfx;
    };

/** Filenames in the client's audio/sfx folder. Clients that don't know them ignore them. */
export interface MechanicSfx {
  /** New cracks form (telegraph). */
  warning?: string;
  /** Cracks burst open. */
  rupture?: string;
}

/** An edge between two orthogonally adjacent tiles. Canonical: "right" = (x,y)|(x+1,y), "down" = (x,y)|(x,y+1). */
export interface FaultEdgeRef {
  x: number;
  y: number;
  dir: "right" | "down";
}

export interface FaultEdge extends FaultEdgeRef {
  opened_turn: number;
  /** Closed by endTurn once turn_number (after the increment) reaches this. */
  expires_turn: number;
  source: "mechanic" | "card";
  source_card_id?: string;
  /** Mechanic faults: already held open once by `persist`. */
  persisted?: boolean;
}

export interface BattleMechanicState {
  config: BattleMechanicConfig;
  defeats_since_destroy?: number;
  /** maelstrom: the quadrants that rotate at the NEXT round end (re-rolled after each rotation when quadrant_count is used). */
  quadrants?: number[];
  /** fault_lines: the edges that rupture at the NEXT round end (fixed when telegraphed, so sims stay deterministic). */
  telegraphed?: FaultEdgeRef[];
}

export interface MechanicTileEffect {
  id: "haunted";
  tag: string;
  matching_bonus: number;
  other_bonus: number;
}
