/** 操作が失敗した理由。Worker 側で HTTP のステータスなどに対応させる。 */
export type FailureReason = "invalid" | "unauthenticated" | "forbidden" | "not_found" | "conflict" | "internal";

export type Failure = { ok: false; error: FailureReason };

export const ok = <T extends object>(value: T) => ({ ok: true as const, ...value });
export const fail = (error: FailureReason): Failure => ({ ok: false, error });
