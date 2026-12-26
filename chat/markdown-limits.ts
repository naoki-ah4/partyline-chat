import type { Root, RootContent } from "mdast";
import type { VFile } from "vfile";

// Markdown には、短い本文から膨大な要素を作る書き方がある。エージェントの1件の投稿で画面が固まり、
// 停止ボタンまで押せなくなるのを防ぐために、大きくなりすぎるものは文字のまま表示する。

const MAX_DEPTH = 50;
const MAX_TABLE_CELLS = 5_000;
/** 同じ記号の並び。区切り線などで普通に使う長さは超えないようにする。 */
const MAX_DELIMITER_RUN = 200;

const DELIMITER_RUN = new RegExp(`([*_~\\[\\]<>!])\\1{${MAX_DELIMITER_RUN},}`);

/** 1行の頭に重ねた、引用と箇条書きの記号。 */
const NESTED_MARKERS = new RegExp(`^(?:[ \\t]*(?:>|[-+*]|\\d{1,9}[.)])){${MAX_DEPTH + 1},}`, "m");

/** 強調の記号の数。解析の時間は、数の2乗で増える。 */
const MAX_EMPHASIS_MARKS = 4_000;

/** 解析するだけでも重い本文か。 */
export const isTooHeavy = (body: string) =>
  DELIMITER_RUN.test(body) || NESTED_MARKERS.test(body) || (body.match(/[*_~]/g)?.length ?? 0) > MAX_EMPHASIS_MARKS;

/** 要素の深さと、表のマスの数を調べる。深い木でもスタックが溢れないように、再帰は使わない。 */
const exceedsLimits = (tree: Root) => {
  let cells = 0;
  const stack: { node: Root | RootContent; depth: number }[] = [{ node: tree, depth: 0 }];
  for (let entry = stack.pop(); entry; entry = stack.pop()) {
    const { node, depth } = entry;
    // 行の足りないマスは、描画のときに見出しの数まで補われる。
    if (node.type === "table") cells += node.children.length * (node.children[0]?.children.length ?? 0);
    if (depth > MAX_DEPTH || cells > MAX_TABLE_CELLS) return true;
    if ("children" in node) for (const child of node.children) stack.push({ node: child, depth: depth + 1 });
  }
  return false;
};

/** 上限を超えた本文を、書かれたままの1つのコードブロックに置き換える remark のプラグイン。 */
export const limitTree = () => (tree: Root, file: VFile) => {
  if (exceedsLimits(tree)) tree.children = [{ type: "code", value: String(file) }];
};
