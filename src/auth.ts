import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    // Perform a dummy compare so mismatched lengths still do work.
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Bearer-token guard for admin endpoints. When `adminToken` is undefined
 * (for unit tests without auth configured), requests pass through.
 */
export function requireAdminToken(adminToken: string | undefined): RequestHandler {
  return (request, response, next) => {
    if (adminToken === undefined) {
      next();
      return;
    }
    const header = request.header("authorization");
    if (!header || !header.startsWith("Bearer ")) {
      response
        .status(401)
        .setHeader("WWW-Authenticate", "Bearer")
        .json({ error: "unauthorized" });
      return;
    }
    const provided = header.slice("Bearer ".length).trim();
    if (!constantTimeEquals(provided, adminToken)) {
      response
        .status(401)
        .setHeader("WWW-Authenticate", "Bearer")
        .json({ error: "unauthorized" });
      return;
    }
    next();
  };
}
