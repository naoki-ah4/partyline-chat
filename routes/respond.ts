import type { Context } from "hono";
import type { Failure, FailureReason } from "../result";

const STATUS = { invalid: 400, unauthenticated: 401, forbidden: 403, not_found: 404, conflict: 409 } as const satisfies Record<FailureReason, number>;

/** Durable Object の結果を JSON で返す。失敗は理由に応じたステータスにする。 */
export const respond = <T extends { ok: true }>(c: Context, result: T | Failure) =>
  result.ok ? c.json(result) : c.json(result, STATUS[result.error]);
