/* eslint-disable camelcase */

/**
 * Weekly saga rotation + per-season theming.
 *
 * - rotation_order: nullable. Seasons with a non-null value that are inside
 *   their date range alternate week by week (ordered by rotation_order),
 *   swapping at the Monday 00:00 UTC instance-period reset. NULL keeps the old
 *   "latest start_date wins" behavior.
 * - theme: client presentation (map/table backgrounds, set id). Clients fall
 *   back to Ragnarok assets when it is empty.
 *
 * Additive only.
 */

exports.up = (pgm) => {
  pgm.addColumns("saga_seasons", {
    rotation_order: { type: "integer", notNull: false },
    theme: { type: "jsonb", notNull: true, default: "{}" },
  });
};

exports.down = (pgm) => {
  pgm.dropColumns("saga_seasons", ["rotation_order", "theme"]);
};
