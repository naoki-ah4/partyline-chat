import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Markdown } from ".";

const render = (body: string, highlights = {}) => renderToStaticMarkup(<Markdown id="m1" body={body} highlights={highlights} />);
const isPlain = (html: string) => html.includes("<pre") && !/<(table|ul|ol|blockquote|em|strong)[ >]/.test(html);

test("普通の Markdown を描画する", () => {
  const html = render("**強調** @hermes\n改行\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] 済み", { hermes: "mention" });
  expect(html).toContain("<strong>強調</strong>");
  expect(html).toContain('<span class="mention">@hermes</span>');
  expect(html).toContain("<br/>");
  expect(html).toContain("<table>");
  expect(html).toContain('type="checkbox"');
});

test.each([
  ["長い区切り線", "-".repeat(80)],
  ["長い区切り線(*)", "*".repeat(80)],
  ["罫線で書いた表", `\`\`\`\n+${"-".repeat(70)}+\n| a |\n+${"-".repeat(70)}+\n\`\`\``],
  ["入れ子の箇条書き", "- a\n  - b\n    - c\n      - d"],
])("普通の投稿にある記号では、文字のままにしない: %s", (_name, body) => {
  expect(render(`## 結果\n\n${body}\n\n**成功**`)).toContain("<strong>成功</strong>");
});

test("HTML は文字のまま出し、危険なリンクは消す", () => {
  const html = render("<img src=x onerror=alert(1)> [a](javascript:alert(1))");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("javascript:");
});

test("画像は読み込まず、リンクにする", () => {
  const html = render("![秘密](https://example.com/x.png?q=1)");
  expect(html).not.toContain("<img");
  expect(html).toContain('href="https://example.com/x.png?q=1"');
});

test("脚注の ID は、メッセージごとに分ける", () => {
  const html = render("a[^1]\n\n[^1]: b");
  expect(html).toContain('id="m1-fn-1"');
  expect(html).toMatch(/<a href="#m1-fn-1"(?![^>]*target)/);
});

test.each([
  ["深い引用", "> ".repeat(2_000)],
  ["詰めて書いた引用", ">".repeat(20_000)],
  ["深い番号付きの箇条書き", "1. ".repeat(6_000)],
  ["引用と箇条書きの入れ子", "> - ".repeat(5_000)],
  ["行ごとに深くなる箇条書き", Array.from({ length: 180 }, (_, depth) => `${" ".repeat(depth)}- a`).join("\n")],
  ["長い強調の記号", `${"*".repeat(10_000)}a${"*".repeat(9_999)}`],
  ["大量の閉じ括弧", "!]".repeat(10_000)],
  ["大量の見出し", "a\n=\n".repeat(5_000)],
  ["閉じない強調の記号", "*a_ ".repeat(5_000)],
  ["マスが膨大になる表", `${"|a".repeat(1_000)}|\n${"|-".repeat(1_000)}|\n${"|\n".repeat(1_000)}`],
  ["たくさんの中くらいの表", `${"|a".repeat(60)}|\n${"|-".repeat(60)}|\n${"|\n".repeat(60)}\n\n`.repeat(30)],
])("描画が膨らむ本文は、文字のまま出す: %s", (_name, body) => {
  const html = render(body);
  expect(isPlain(html)).toBe(true);
  expect(html.length).toBeLessThan(body.length * 5 + 1_000);
});
