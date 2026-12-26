import { decodeTime, isValid } from "ulid";
import { expect, test } from "vitest";
import { createIdGenerator } from "./ids";

test("発行した順に大きくなる", () => {
  const nextId = createIdGenerator();
  const ids = Array.from({ length: 1000 }, nextId);

  expect(ids.every(isValid)).toBe(true);
  expect(ids).toEqual([...ids].sort());
  expect(new Set(ids).size).toBe(1000);
});

test("ID から作成時刻を取り出せる", () => {
  const before = Date.now();
  const id = createIdGenerator()();

  expect(decodeTime(id)).toBeGreaterThanOrEqual(before);
  expect(decodeTime(id)).toBeLessThanOrEqual(Date.now());
});

test("過去に発行した ID より必ず大きくなる", () => {
  const future = "7ZZZZZZZZZ0000000000000000";
  const nextId = createIdGenerator(future);

  const first = nextId();
  const second = nextId();

  expect(first > future).toBe(true);
  expect(second > first).toBe(true);
  expect(isValid(first)).toBe(true);
});
