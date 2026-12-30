import type { Response, NextFunction } from "express";
import type { AuthenticatedRequest } from "../../types/middleware.types";
import { preview } from "../../services/sagaPreview.service";
import { getClientVersionFromHeader } from "../../utils/clientVersion";
export async function sagaPreview(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  try {
    const data = await preview(
      req.user!.user_id,
      getClientVersionFromHeader(req.headers),
      req.method === "GET" ? {} : req.body
    );
    res
      .set("Cache-Control", "private, no-store")
      .json({ status: "success", data });
  } catch (e) {
    if (e instanceof Error && "statusCode" in e)
      res
        .status(Number(e.statusCode))
        .json({ status: "error", message: e.message });
    else next(e);
  }
}
