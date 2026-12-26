import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createChatClient } from "../chat/client";
import { ChatContext } from "../chat/context";
import { ConnectionNotice } from "../components/ConnectionNotice";
import { Sidebar } from "../components/Sidebar";
import styles from "./chat.module.css";

/** チャットの全画面を包む。ページを移っても作り直されないので、接続と状態はここで持つ。 */
export const ChatLayout = ({ children }: { children: ReactNode }) => {
  const [client] = useState(createChatClient);
  const [path, setPath] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const state = useSyncExternalStore(client.subscribe, client.getState, client.getState);
  useEffect(() => client.start(), [client]);

  const side = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const opener = document.activeElement as HTMLElement | null;
    side.current!.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented) setMenuOpen(false);
    };
    // 広い画面では一覧がいつも出ている。開いたままにすると、本文を操作できなくなる。
    const wide = matchMedia("(min-width: 761px)");
    const close = () => setMenuOpen(false);
    document.addEventListener("keydown", onKeyDown);
    wide.addEventListener("change", close);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      wide.removeEventListener("change", close);
      opener?.focus();
    };
  }, [menuOpen]);

  const unread = Object.values(state.unread).reduce((sum, count) => sum + count, 0);
  return (
    <ChatContext value={{ client, state, path, setPath, openMenu: () => setMenuOpen(true) }}>
      <title>{unread > 0 ? `(${unread}) partyline` : "partyline"}</title>
      <div className={styles.app}>
        <div ref={side} tabIndex={-1} className={menuOpen ? `${styles.side} ${styles.sideOpen}` : styles.side}>
          <Sidebar onNavigate={() => setMenuOpen(false)} />
        </div>
        {menuOpen && <button type="button" aria-label="メニューを閉じる" className={styles.backdrop} onClick={() => setMenuOpen(false)} />}
        <main className={styles.main} inert={menuOpen}>
          <ConnectionNotice />
          {children}
        </main>
      </div>
    </ChatContext>
  );
};
