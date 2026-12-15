import type { NextFunction, Response } from "express";
import jwt from "jsonwebtoken";

import { UserModel } from "../modules/basic_modules/user/user.model";
import type { AuthRequest } from "./auth";

/**
 * Attaches req.user when a valid Bearer token is present. A missing, expired or
 * invalid token is not an error: the request simply continues as a guest.
 */
export const optionalAuth = async (req: AuthRequest, _res: Response, next: NextFunction) => {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return next();
  try {
    const decoded: any = jwt.verify(header.split(" ")[1], process.env.JWT_SECRET_KEY as string);
    const userId = decoded._id || decoded.id || decoded.user?._id || decoded.user?.id;
    if (userId) {
      const user = await UserModel.findById(userId);
      if (user) req.user = user;
    }
  } catch {
    // ignore: treat as guest
  }
  next();
};
