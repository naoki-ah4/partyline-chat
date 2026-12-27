import { IconMenu2, IconPlayerPause } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { useChat } from "../../chat/context";
import { IconButton } from "../IconButton";
import styles from "./index.module.css";

type Props = { title: string; icon?: ReactNode; /** 停止中であることを伝える短い言葉。 */ paused?: string | false; children?: ReactNode };

/** 各ページの一番上の帯。狭い画面では、ルームの一覧を開くボタンが付く。 */
export const PageHeader = ({ title, icon, paused, children }: Props) => {
  const { openMenu } = useChat();
  return (
    <header className={styles.header}>
      <IconButton label="メニュー" className={styles.menu} onClick={openMenu}>
        <IconMenu2 size={20} />
      </IconButton>
      {icon}
      <h1 className={styles.title}>{title}</h1>
      <p role="status" className={styles.status}>
        {paused && (
          <>
            <IconPlayerPause size={16} />
            <span>{paused}</span>
          </>
        )}
      </p>
      {children}
    </header>
  );
};
