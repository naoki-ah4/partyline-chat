import type { Element, Root } from "hast";
import { expect, test } from "vitest";
import { highlightMentions } from "./mentions";

const text = (value: string) => ({ type: "text" as const, value });
const element = (tagName: string, ...children: Element["children"]): Element => ({ type: "element", tagName, properties: {}, children });

/** 目立たせた文字だけを取り出す。 */
const highlighted = (names: string[], ...children: Element["children"]) => {
  const tree: Root = { type: "root", children: [element("p", ...children)] };
  highlightMentions(Object.fromEntries(names.map((name) => [name, "m"])))()(tree);
  return [...JSON.stringify(tree).matchAll(/"className":\["m"\]\},"children":\[\{"type":"text","value":"([^"]+)"/g)].map(([, value]) => value);
};

test("宛先になった名前だけを目立たせる", () => {
  expect(highlighted(["hermes"], text("@hermes と @muse と @HERMES。"))).toEqual(["@hermes", "@HERMES"]);
});

test("長い名前や、メールアドレスの一部には反応しない", () => {
  expect(highlighted(["hermes"], text("@hermes-2 a@hermes @hermes- @hermes_x"))).toEqual(["@hermes"]);
  expect(highlighted(["hermes", "hermes-2"], text("@hermes-2"))).toEqual(["@hermes-2"]);
});

test("コードの中は目立たせず、強調の中は目立たせる", () => {
  expect(highlighted(["hermes"], element("code", text("@hermes")))).toEqual([]);
  expect(highlighted(["hermes"], element("strong", text("@hermes")))).toEqual(["@hermes"]);
});
