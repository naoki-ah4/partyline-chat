import type { Context, ErrorHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { fail, type Failure, type FailureReason } from "../result";

const STATUS = { invalid: 400, unauthenticated: 401, forbidden: 403, not_found: 404, conflict: 409, internal: 500 } as const satisfies Record<FailureReason, number>;

/** Durable Object の結果を JSON で返す。失敗は理由に応じたステータスにする。 */
export const respond = <T extends { ok: true }>(c: Context, result: T | Failure) =>
  result.ok ? c.json(result) : c.json(result, STATUS[result.error]);

/** 例外を、他の失敗と同じ形の JSON にする。JSON として読めない本文は 400、それ以外は 500。 */
export const respondError: ErrorHandler = (error, c) => {
  if (error instanceof HTTPException && error.status === 400) return respond(c, fail("invalid"));
  console.error(error);
  return respond(c, fail("internal"));
};
