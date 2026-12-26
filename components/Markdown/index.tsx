import { Component, memo, useMemo, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { isTooHeavy, limitTree } from "../../chat/markdown-limits";
import { highlightMentions, type Highlights } from "../../chat/mentions";
import styles from "./index.module.css";

const components: Components = {
  a: ({ node: _, ...props }) =>
    props.href?.startsWith("#") ? (
      // 脚注への移動。URL は変えずに、その場所を見せるだけにする。
      <a
        {...props}
        onClick={(event) => {
          event.preventDefault();
          document.getElementById(decodeURIComponent(event.currentTarget.hash.slice(1)))?.scrollIntoView({ block: "nearest" });
        }}
      />
    ) : (
      <a {...props} target="_blank" rel="noreferrer" />
    ),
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

const remarkPlugins = [remarkGfm, remarkBreaks, limitTree];

/** 描画に失敗したら、書かれたままの本文を出す。1件の本文のせいで、画面全体が消えないように。 */
class PlainOnError extends Component<{ plain: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.plain : this.props.children;
  }
}

type Props = { /** ページの中で一意な名前。脚注の ID が他のメッセージと重ならないようにする。 */ id: string; body: string; highlights: Highlights };

/** メッセージの本文を表示する。HTML は描画せず、書かれたままの文字として出す。描画が重くなりすぎる本文も、文字のまま出す。 */
export const Markdown = memo(({ id, body, highlights }: Props) => {
  const rehypePlugins = useMemo(() => [highlightMentions(highlights)], [highlights]);
  const remarkRehypeOptions = useMemo(() => ({ clobberPrefix: `${id}-`, footnoteLabel: "脚注" }), [id]);
  const plain = <pre className={styles.plain}>{body}</pre>;
  return (
    <div className={styles.markdown}>
      {isTooHeavy(body) ? (
        plain
      ) : (
        <PlainOnError plain={plain}>
          <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} remarkRehypeOptions={remarkRehypeOptions} components={components}>
            {body}
          </ReactMarkdown>
        </PlainOnError>
      )}
    </div>
  );
});
