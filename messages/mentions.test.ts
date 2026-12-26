import { expect, test } from "vitest";
import { expandMentions, parseMentions } from "./mentions";

const HERMES = "01JG0000000000000000HERMES";
const CLAUDE = "01JG00000000000000000000CC";
const OUTSIDER = "01JG00000000000000000000XX";
const members = new Map([
  ["hermes", HERMES],
  ["claude-code", CLAUDE],
]);

test("@handle を <@参加者ID> に置き換え、宛先として返す", () => {
  expect(parseMentions("@hermes これ見て", members)).toEqual({
    body: `<@${HERMES}> これ見て`,
    mentioned: [HERMES],
    unresolved: [],
    broadcast: false,
  });
});

test("宛先は現れた順で、重複しない", () => {
  const parsed = parseMentions("@claude-code と @hermes、それから @claude-code", members);

  expect(parsed.mentioned).toEqual([CLAUDE, HERMES]);
  expect(parsed.body).toBe(`<@${CLAUDE}> と <@${HERMES}>、それから <@${CLAUDE}>`);
});

test.each([
  ["行頭", "@hermes", `<@${HERMES}>`],
  ["空白のあと", "やあ @hermes", `やあ <@${HERMES}>`],
  ["日本語のあと", "お願い@hermes", `お願い<@${HERMES}>`],
  ["括弧の中", "(@hermes)", `(<@${HERMES}>)`],
  ["句読点が続く", "@hermes、見て", `<@${HERMES}>、見て`],
  ["ピリオドが続く", "ask @hermes.", `ask <@${HERMES}>.`],
  ["ハイフンが続く", "@hermes- 以上", `<@${HERMES}>- 以上`],
  ["大文字で書かれている", "@Hermes", `<@${HERMES}>`],
  ["2行目", "一行目\n@hermes", `一行目\n<@${HERMES}>`],
  ["1行で閉じた ``` のあと", "```npm test``` を実行\n@hermes", `\`\`\`npm test\`\`\` を実行\n<@${HERMES}>`],
  ["箇条書きの中のコードブロックのあと", "- ```\n  x\n  ```\n@hermes", `- \`\`\`\n  x\n  \`\`\`\n<@${HERMES}>`],
  ["CRLF で閉じたコードブロックのあと", "```\nx\n```\r\n@hermes", `\`\`\`\nx\n\`\`\`\r\n<@${HERMES}>`],
  ["柵を閉じずに終わった引用のあと", "> ```\n> x\n\n@hermes", `> \`\`\`\n> x\n\n<@${HERMES}>`],
  ["柵を閉じずに終わった箇条書きのあと", "- ```\n  x\n\n@hermes", `- \`\`\`\n  x\n\n<@${HERMES}>`],
  ["閉じていないバッククォートのあと", "`` @hermes `", `\`\` <@${HERMES}> \``],
])("%s でもメンションになる", (_name, body, stored) => {
  expect(parseMentions(body, members)).toMatchObject({ body: stored, mentioned: [HERMES] });
});

test.each([
  ["メールアドレス", "hermes@hermes.example.com"],
  ["メールアドレス(記号つき)", "first.last+tag@hermes"],
  ["@ が続く", "@@hermes"],
  ["インラインコード", "`@hermes` と書く"],
  ["二重のバッククォート", "``@hermes ` ``"],
  ["コードブロック", "```\n@hermes\n```"],
  ["言語つきのコードブロック", "```ts\n@hermes\n```"],
  ["チルダのコードブロック", "~~~\n@hermes\n~~~"],
  ["閉じていないコードブロック", "```\n@hermes"],
  ["箇条書きの中のコードブロック", "- ```\n  @hermes\n  ```"],
  ["深く字下げしたコードブロック", "1. 手順\n\n    ```\n    @hermes\n    ```"],
  ["引用の中のコードブロック", "> ```\n> @hermes\n> ```"],
  ["改行が CRLF のコードブロック", "```ts\r\n@hermes\r\n```\r\n"],
  ["柵の中の、箇条書きの柵", "```\n- ```\n@hermes\n```"],
  ["柵の中の、引用の柵", "```\n> ```\n@hermes\n```"],
  ["柵の中の、言語名が付いた行", "```\n```ts\n@hermes\n```"],
  ["長い柵の中の短い柵", "````\n```\n@hermes\n```\n````"],
])("%s はメンションにならない", (_name, body) => {
  expect(parseMentions(body, members)).toEqual({ body, mentioned: [], unresolved: [], broadcast: false });
});

test("コードブロックの外だけを置き換える", () => {
  const parsed = parseMentions("@hermes\n```\n@hermes\n```\n@hermes と `@hermes`", members);

  expect(parsed.body).toBe(`<@${HERMES}>\n\`\`\`\n@hermes\n\`\`\`\n<@${HERMES}> と \`@hermes\``);
});

test("メンバーにいない名前は文字のまま残し、unresolved として返す", () => {
  expect(parseMentions("@calude と @hermes と @calude", members)).toEqual({
    body: `@calude と <@${HERMES}> と @calude`,
    mentioned: [HERMES],
    unresolved: ["calude"],
    broadcast: false,
  });
});

test("@agents は一括指令として返し、文字のまま残す", () => {
  expect(parseMentions("@agents 全員集合", members)).toEqual({
    body: "@agents 全員集合",
    mentioned: [],
    unresolved: [],
    broadcast: true,
  });
});

test("本文に直接書かれた <@参加者ID> は、メンバーならメンションになる", () => {
  expect(parseMentions(`<@${HERMES}> と <@${OUTSIDER}>`, members)).toEqual({
    body: `<@${HERMES}> と <@${OUTSIDER}>`,
    mentioned: [HERMES],
    unresolved: [],
    broadcast: false,
  });
});

test("<@参加者ID> を今の handle に展開する", () => {
  const handles = new Map([[HERMES, "hermes-renamed"]]);

  expect(expandMentions(`<@${HERMES}> と <@${OUTSIDER}> と \`<@${HERMES}>\``, handles)).toBe(
    `@hermes-renamed と <@${OUTSIDER}> と \`<@${HERMES}>\``,
  );
});

test("解析して展開すると、元の本文に戻る", () => {
  const body = "@hermes と @claude-code に\n```\n@hermes\n```\n@nobody";
  const handles = new Map([...members].map(([handle, id]) => [id, handle]));

  expect(expandMentions(parseMentions(body, members).body, handles)).toBe(body);
});

test.each([
  ["長さの違うバッククォートの並び", "x" + "`".repeat(6000) + ("a" + "`".repeat(2999)).repeat(4)],
  ["長さがすべて違うバッククォートの並び", Array.from({ length: 199 }, (_, n) => "`".repeat(n + 1)).join("a")],
  ["柵に見える長い並びと、同じ行の閉じ", "`".repeat(19_990) + "a`"],
  ["長い ~ の並びと CR", "~".repeat(19_990) + "\r\n"],
  ["長い ~ の並びと行区切り文字", "~".repeat(19_990) + "\u2028a"],
  ["長い柵のあとの長い空白", "```\n```" + " ".repeat(19_980) + "a"],
  ["短い柵の繰り返し", "```\n~~~\n".repeat(2_400)],
  ["長い記号の並び", "@" + "-".repeat(19_990) + "a"],
  ["柵の前の長い字下げ", " ".repeat(19_990) + "a"],
  ["柵の前の長い数字", "1".repeat(19_990) + "a"],
])("本文の上限に近い長さでも、すぐに終わる: %s", (_name, body) => {
  // 全員が1つの Durable Object を使うので、1件の解析が長引くと全体が止まる。
  const started = performance.now();
  expandMentions(parseMentions(body, members).body, new Map([[HERMES, "hermes"]]));
  expect(performance.now() - started).toBeLessThan(100);
});
