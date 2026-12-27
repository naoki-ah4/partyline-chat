import { expect, test } from "vitest";
import { agentCommandOf, applySuggestion, complete, parseCommand } from "./composer";

const members = [
  { handle: "hermes", displayName: "ヘルメス", kind: "agent" },
  { handle: "naoki", displayName: "naoki", kind: "human" },
];
const values = (text: string) => complete(text, text.length, members)?.suggestions.map(({ value }) => value) ?? null;

test("コマンドは、それだけが書かれているときに解釈する", () => {
  expect(parseCommand("/stop")).toMatchObject({ command: { type: "pause", all: false } });
  expect(parseCommand(" /Resume \n")).toMatchObject({ command: { type: "resume", all: false } });
  for (const body of ["/stop 全部", "/stop全部", "/stop。", "/stop!", "/stop al", "/stop all 今すぐ", "/refill all"]) {
    expect(parseCommand(body)).toEqual({ malformed: body.slice(1).match(/^[a-z]+/)![0] });
  }
  for (const body of ["/stop_all", "/stopall", "/stop-all"]) expect(parseCommand(body)).toEqual({ malformed: "stop" });
  expect(parseCommand("/stop all")).toMatchObject({ command: { type: "pause", all: true } });
  expect(parseCommand("/RESUME  All ")).toMatchObject({ command: { type: "resume", all: true } });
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
  expect(values("/re")).toEqual(["/resume", "/resume all", "/refill"]);
  expect(values("/stop")).toEqual(["/stop", "/stop all"]);
  expect(values("/stop ")).toBeNull();
  expect(values("/stop a")).toEqual(["/stop all"]);
  expect(values("a /re")).toBeNull();
});

test("エージェントがいなければ @agents は出さない", () => {
  expect(complete("@a", 2, [members[1]!])).toBeNull();
});

test("カーソルの位置に補完し、空白を1つ入れる", () => {
  expect(applySuggestion("@he 頼む", 3, 0, "@hermes")).toEqual({ text: "@hermes 頼む", caret: 8 });
  expect(applySuggestion("ねえ@he", 5, 2, "@hermes")).toEqual({ text: "ねえ@hermes ", caret: 10 });
});

test("DM では、ルームへのコマンドと全エージェント宛てを出さない", () => {
  const inDm = (text: string) => complete(text, text.length, [members[0]!], true)?.suggestions.map(({ value }) => value) ?? null;
  expect(inDm("/")).toEqual(["/cancel", "/new", "/compact", "/stop all", "/resume all"]);
  expect(inDm("@")).toEqual(["@hermes"]);
});

test("エージェントへのコマンドは、それだけを書いたときに見分ける", () => {
  expect(agentCommandOf(" /Cancel ")).toBe("cancel");
  expect(agentCommandOf("@hermes /cancel")).toBeNull();
  expect(agentCommandOf("/cancel して")).toBeNull();
});
