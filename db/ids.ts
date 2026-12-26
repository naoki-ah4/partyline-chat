import { incrementBase32, monotonicFactory } from "ulid";
import * as v from "valibot";

/** ULID の形をした文字列。 */
export const Ulid = v.pipe(v.string(), v.regex(/^[0-9A-HJKMNP-TV-Z]{26}$/));

/** サーバー自身を表す参加者の ID。ULID として発行されることのない値。 */
export const SYSTEM_ID = "00000000000000000000000000";

const TIME_LENGTH = 10;

/**
 * 単調増加の ULID を発行する関数を作る。
 * `last` には、これまでに発行した最大の ID を渡す。Durable Object が作り直されても順序が戻らないようにするため。
 */
export const createIdGenerator = (last = "") => {
  const next = monotonicFactory();
  return () => {
    let id = next();
    if (id <= last) id = last.slice(0, TIME_LENGTH) + incrementBase32(last.slice(TIME_LENGTH));
    last = id;
    return id;
  };
};
