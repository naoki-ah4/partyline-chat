import { incrementBase32, monotonicFactory } from "ulid";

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
