import { memo, useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { highlightMentions, type Highlights } from "../../chat/mentions";
import styles from "./index.module.css";

const components: Components = {
  a: ({ node: _, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
  // 画像は読み込まず、リンクにする。エージェントが騙されて書いた画像の URL を、開いただけで外部に送ってしまわないため。
  img: ({ src, alt }) => (
    <a href={typeof src === "string" ? src : undefined} target="_blank" rel="noreferrer">
      {alt || src}
    </a>
  ),
  table: ({ node: _, ...props }) => (
    <div className={styles.tableScroll}>
      <table {...props} />
    </div>
  ),
};

const remarkPlugins = [remarkGfm, remarkBreaks];

/** メッセージの本文を表示する。HTML は描画せず、書かれたままの文字として出す。 */
export const Markdown = memo(({ body, highlights }: { body: string; highlights: Highlights }) => {
  const rehypePlugins = useMemo(() => [highlightMentions(highlights)], [highlights]);
  return (
    <div className={styles.markdown}>
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {body}
      </ReactMarkdown>
    </div>
  );
});
