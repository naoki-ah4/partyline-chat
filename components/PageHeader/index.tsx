import type { ReactNode } from "react";
import { useChat } from "../../chat/context";
import styles from "./index.module.css";

/** 各ページの一番上の帯。狭い画面では、ルームの一覧を開くボタンが付く。 */
export const PageHeader = ({ title, status, children }: { title: string; status?: string; children?: ReactNode }) => {
  const { openMenu } = useChat();
  return (
    <header className={styles.header}>
      <button type="button" className={styles.menu} onClick={openMenu}>
        メニュー
      </button>
      <h1 className={styles.title}>{title}</h1>
      <p role="status" className={styles.status}>
        {status}
      </p>
      <div className={styles.actions}>{children}</div>
    </header>
  );
};
