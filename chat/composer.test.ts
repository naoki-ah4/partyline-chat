import { expect, test } from "vitest";
import { applySuggestion, complete, parseCommand } from "./composer";

const members = [
  { handle: "hermes", displayName: "ヘルメス", kind: "agent" },
  { handle: "naoki", displayName: "naoki", kind: "human" },
];
const values = (text: string) => complete(text, text.length, members)?.suggestions.map(({ value }) => value) ?? null;

test("コマンドは、それだけが書かれているときに解釈する", () => {
  expect(parseCommand("/stop")).toMatchObject({ command: { type: "pause" }, malformed: false });
  expect(parseCommand(" /Resume \n")).toMatchObject({ command: { type: "resume" }, malformed: false });
  for (const body of ["/stop 全部", "/stop全部", "/stop。", "/stop!"]) expect(parseCommand(body)).toMatchObject({ malformed: true });
});

test("知らないコマンドやパスは、ただの本文にする", () => {
  expect(parseCommand("/usr/bin を見て")).toBeNull();
  expect(parseCommand("/stopwatch")).toBeNull();
  expect(parseCommand("/stop/x")).toBeNull();
  expect(parseCommand("止めて /stop")).toBeNull();
});

test("書きかけの @ に、ルームのメンバーと全エージェントを出す", () => {
  expect(values("@")).toEqual(["@hermes", "@naoki", "@agents"]);
  expect(values("ねえ@HE")).toEqual(["@hermes"]);
  expect(values("@ヘル")).toBeNull();
  expect(values("mail@her")).toBeNull();
  expect(values("@hermes ")).toBeNull();
});

test("コマンドは、先頭に書いたときだけ補完する", () => {
  expect(values("/re")).toEqual(["/resume", "/refill"]);
  expect(values("a /re")).toBeNull();
});

test("エージェントがいなければ @agents は出さない", () => {
  expect(complete("@a", 2, [members[1]!])).toBeNull();
});

test("カーソルの位置に補完し、空白を1つ入れる", () => {
  expect(applySuggestion("@he 頼む", 3, 0, "@hermes")).toEqual({ text: "@hermes 頼む", caret: 8 });
  expect(applySuggestion("ねえ@he", 5, 2, "@hermes")).toEqual({ text: "ねえ@hermes ", caret: 10 });
});
