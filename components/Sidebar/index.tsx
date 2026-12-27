import { IconHash, IconPlayerPause, IconPlus, IconUsers, IconX } from "@tabler/icons-react";
import { Link } from "crossbuck/client";
import { useChat } from "../../chat/context";
import type { Room } from "../../chat/types";
import { DrawerClose } from "../Drawer";
import { IconButton } from "../IconButton";
import { useCreateRoom } from "./create-room";
import styles from "./index.module.css";

/** ルームの一覧。引き出しの中に出すときは、`onClose` を渡す。 */
export const Sidebar = ({ onClose }: { onClose?: () => void }) => {
  const { state, self, isAdmin, path } = useChat();
  const createRoom = useCreateRoom(onClose);
  const rooms = (state.rooms ?? []).filter((room) => !room.archived);

  const roomLink = (room: Room) => (
    <li key={room.id}>
      <Link href={`/rooms/${room.id}`} onClick={onClose} aria-current={path === `/rooms/${room.id}` ? "page" : undefined} className={styles.link}>
        <IconHash size={18} />
        <span className={styles.name}>{room.name}</span>
        {room.paused && (
          <span className={styles.paused}>
            <IconPlayerPause size={14} />
            <span>停止中</span>
          </span>
        )}
        {state.unread[room.id] && (
          <span className={styles.unread}>
            {state.unread[room.id]}
            <span className={styles.hidden}>件の未読</span>
          </span>
        )}
      </Link>
    </li>
  );

  const joined = rooms.filter((room) => room.joined);
  const others = rooms.filter((room) => !room.joined);
  return (
    <nav aria-label="ルーム" className={styles.sidebar}>
      <div className={styles.brand}>
        <span className={styles.name}>partyline</span>
        {onClose && (
          <DrawerClose
            render={
              <IconButton label="閉じる">
                <IconX size={20} />
              </IconButton>
            }
          />
        )}
      </div>
      <div className={styles.scroll}>
        <div className={styles.heading}>
          <h2>ルーム</h2>
          {isAdmin && (
            <IconButton label="ルームを作成" onClick={createRoom.open}>
              <IconPlus size={18} />
            </IconButton>
          )}
        </div>
        <ul className={styles.list}>{joined.map(roomLink)}</ul>
        {others.length > 0 && (
          <>
            <div className={styles.heading}>
              <h2>未参加のルーム</h2>
            </div>
            <ul className={styles.list}>{others.map(roomLink)}</ul>
          </>
        )}
      </div>
      <div className={styles.footer}>
        {state.paused && (
          <p className={styles.stopped}>
            <IconPlayerPause size={16} />
            <span>全ルーム停止中</span>
          </p>
        )}
        <Link href="/participants" onClick={onClose} aria-current={path === "/participants" ? "page" : undefined} className={styles.link}>
          <IconUsers size={18} />
          <span className={styles.name}>参加者</span>
          {self && <span className={styles.self}>@{self.handle}</span>}
        </Link>
      </div>
      {createRoom.dialog}
    </nav>
  );
};
