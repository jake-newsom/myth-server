import { Response, NextFunction } from "express";
import { AuthenticatedRequest } from "../../types/middleware.types";
import db from "../../config/db.config";
import seasons from "../../models/sagaSeason.model";
import { getClientVersionFromHeader } from "../../utils/clientVersion";
import { meetsMinAppVersion } from "../../utils/catalogVersion";

export function supportsSaga(min: string | null | undefined, version?: string) {
  return (
    !min ||
    (!!version &&
      /^\d+\.\d+\.\d+$/.test(version) &&
      meetsMinAppVersion(min, { clientVersion: version }))
  );
}

// Resolve indirect references before any progress, draft or currency mutation.
export async function sagaAccess(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  try {
    const version = getClientVersionFromHeader(req.headers);
    const path = req.route.path as string;
    if (path.startsWith("/seasons") && req.method !== "GET") return next();
    const id =
      req.params.seasonId ??
      (req.method === "GET" ? req.query.season_id : req.body?.season_id);
    const deny = () => {
      res.status(404).json({ status: "error", message: "Saga unavailable" });
    };
    if (req.params.runId || req.params.sagaCardId) {
      const { rows } = await db.query(
        `SELECT s.min_app_version FROM saga_runs r
        JOIN saga_seasons s USING(season_id) WHERE s.published AND r.player_id=$1 AND r.run_id=
        ${
          req.params.runId
            ? "$2"
            : "(SELECT run_id FROM saga_cards WHERE saga_card_id=$2)"
        }`,
        [req.user?.user_id, req.params.runId || req.params.sagaCardId]
      );
      if (!rows.length || !supportsSaga(rows[0].min_app_version, version))
        return deny();
    } else if (id != null || !["/seasons", "/runs"].includes(path)) {
      if (id != null && (typeof id !== "string" || !id.trim())) return deny();
      const active = await seasons.findActive();
      if (id && active?.season_id !== id) return deny();
      if (active && !supportsSaga(active.min_app_version, version)) {
        res
          .status(409)
          .json({
            status: "error",
            message: "Update the app to play this saga",
          });
        return;
      }
    }
    next();
  } catch (error) {
    next(error);
  }
}
