import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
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

  const unread = Object.values(state.unread).reduce((sum, count) => sum + count, 0);
  return (
    <ChatContext value={{ client, state, path, setPath, openMenu: () => setMenuOpen(true) }}>
      <title>{unread > 0 ? `(${unread}) partyline` : "partyline"}</title>
      <div className={styles.app}>
        <div className={menuOpen ? `${styles.side} ${styles.sideOpen}` : styles.side}>
          <Sidebar onNavigate={() => setMenuOpen(false)} />
        </div>
        {menuOpen && <button type="button" aria-label="メニューを閉じる" className={styles.backdrop} onClick={() => setMenuOpen(false)} />}
        <main className={styles.main}>
          <ConnectionNotice />
          {children}
        </main>
      </div>
    </ChatContext>
  );
};
