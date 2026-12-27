import { Tooltip } from "@base-ui/react/tooltip";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createChatClient } from "../chat/client";
import { ChatContext } from "../chat/context";
import { unreadCount } from "../chat/state";
import { ConnectionNotice } from "../components/ConnectionNotice";
import { Drawer } from "../components/Drawer";
import { Sidebar } from "../components/Sidebar";
import { useNarrow } from "../components/useNarrow";
import styles from "./chat.module.css";

/** チャットの全画面を包む。ページを移っても作り直されないので、接続と状態はここで持つ。 */
export const ChatLayout = ({ children }: { children: ReactNode }) => {
  const [client] = useState(createChatClient);
  const [path, setPath] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const narrow = useNarrow(760);
  const state = useSyncExternalStore(client.subscribe, client.getState, client.getState);
  useEffect(() => client.start(), [client]);

  // 広い画面では一覧がいつも出ている。幅が変わったら、開いていた分は閉じる。
  useEffect(() => setMenuOpen(false), [narrow]);

  const unread = (state.rooms ?? []).filter((room) => !room.archived).reduce((sum, room) => sum + unreadCount(state, room.id), 0);
  return (
    <ChatContext value={{ client, state, path, setPath, openMenu: () => setMenuOpen(true) }}>
      <title>{unread > 0 ? `(${unread > 99 ? "99+" : unread}) partyline` : "partyline"}</title>
      <Tooltip.Provider>
        <div className={styles.app}>
          <div className={styles.side}>
            <Sidebar />
          </div>
          <Drawer open={menuOpen && narrow} onClose={() => setMenuOpen(false)} side="left" label="メニュー">
            <Sidebar onClose={() => setMenuOpen(false)} />
          </Drawer>
          <main className={styles.main}>
            <ConnectionNotice />
            {children}
          </main>
        </div>
      </Tooltip.Provider>
    </ChatContext>
  );
};
