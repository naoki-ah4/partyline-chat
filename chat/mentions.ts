import type { Element, ElementContent, Root, RootContent } from "hast";

/** 目立たせる名前と、そのときに付ける class。 */
export type Highlights = Record<string, string>;

/** メンションを目立たせる rehype のプラグイン。どの名前がメンションだったかは、サーバーが付けた宛先で決まる。 */
export const highlightMentions = (highlights: Highlights) => {
  // 長い名前から試す。`hermes` と `hermes-2` があるとき、短い方で止まらないように。
  const names = Object.keys(highlights).sort((a, b) => b.length - a.length);
  // 名前に使える文字だけなので、正規表現の記号は含まれない。後ろに名前の続きがあれば、別の名前と見なす。
  const pattern = new RegExp(`(?<![A-Za-z0-9._+@-])@(${names.join("|")})(?![-_]*[A-Za-z0-9])`, "gi");

  const split = (value: string): ElementContent[] => {
    const parts: ElementContent[] = [];
    let end = 0;
    for (const match of value.matchAll(pattern)) {
      if (match.index > end) parts.push({ type: "text", value: value.slice(end, match.index) });
      const className = highlights[match[1]!.toLowerCase()]!;
      parts.push({ type: "element", tagName: "span", properties: { className: [className] }, children: [{ type: "text", value: match[0] }] });
      end = match.index + match[0].length;
    }
    if (end < value.length) parts.push({ type: "text", value: value.slice(end) });
    return parts;
  };

  const visit = (node: Root | Element) => {
    const children = node.children as (RootContent & ElementContent)[];
    node.children = children.flatMap((child): ElementContent[] => {
      if (child.type === "text") return split(child.value);
      if (child.type === "element" && child.tagName !== "code") visit(child);
      return [child];
    });
  };

  return () => (tree: Root) => {
    if (names.length > 0) visit(tree);
  };
};
