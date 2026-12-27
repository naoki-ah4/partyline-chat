import { IconChevronRight, IconHash, IconLoader2, IconPlayerPause, IconPlus, IconSettings, IconUsers, IconX } from "@tabler/icons-react";
import { Link } from "crossbuck/client";
import { useState } from "react";
import { useChat } from "../../chat/context";
import { unreadCount } from "../../chat/state";
import type { Room } from "../../chat/types";
import { Avatar } from "../Avatar";
import { DrawerClose } from "../Drawer";
import { IconButton } from "../IconButton";
import { Logo } from "../Logo";
import { PeoplePicker } from "../PeoplePicker";
import { useOpenDm } from "../useOpenDm";
import { useCreateRoom } from "./create-room";
import styles from "./index.module.css";

/** ルームと DM の一覧。引き出しの中に出すときは、`onClose` を渡す。 */
export const Sidebar = ({ onClose }: { onClose?: () => void }) => {
  const { state, self, isAdmin, path } = useChat();
  const createRoom = useCreateRoom(onClose);
  const [startingDm, setStartingDm] = useState(false);
  const { openDm } = useOpenDm();
  const rooms = (state.rooms ?? []).filter((room) => !room.archived);
  const archived = (state.rooms ?? []).filter((room) => room.archived);

  const label = (room: Room) => {
    if (room.kind === "room") {
      return (
        <>
          <IconHash size={18} />
          <span className={styles.name}>{room.name}</span>
        </>
      );
    }
    const peer = state.participants?.find(({ id }) => id === room.peerId);
    return (
      peer && (
        <>
          <Avatar handle={peer.handle} participant={peer} small />
          <span className={styles.name}>{peer.displayName}</span>
        </>
      )
    );
  };

  const roomLink = (room: Room) => {
    const unread = room.archived ? 0 : unreadCount(state, room.id);
    return (
      <li key={room.id}>
        <Link href={`/rooms/${room.id}`} onClick={onClose} aria-current={path === `/rooms/${room.id}` ? "page" : undefined} className={styles.link}>
          {label(room)}
          {room.paused && (
            <span className={styles.paused}>
              <IconPlayerPause size={14} />
              <span>停止中</span>
            </span>
          )}
          {(state.working[room.id] ?? []).length > 0 && (
            <span className={styles.working}>
              <IconLoader2 size={16} />
              <span className={styles.hidden}>作業中</span>
            </span>
          )}
          {unread > 0 && (
            <span className={styles.unread}>
              {unread > 99 ? "99+" : unread}
              <span className={styles.hidden}>件の未読</span>
            </span>
          )}
        </Link>
      </li>
    );
  };

  const joined = rooms.filter((room) => room.kind === "room" && room.joined);
  const dms = rooms.filter((room) => room.kind === "dm");
  const others = rooms.filter((room) => !room.joined);
  return (
    <nav aria-label="ルームと DM" className={styles.sidebar}>
      <div className={styles.brand}>
        <Link href="/" onClick={onClose} className={styles.home}>
          <Logo size={26} />
          <span>partyline</span>
        </Link>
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
        <div className={styles.heading}>
          <h2>DM</h2>
          <IconButton label="DM を始める" onClick={() => setStartingDm(true)}>
            <IconPlus size={18} />
          </IconButton>
        </div>
        <ul className={styles.list}>{dms.map(roomLink)}</ul>
        {archived.length > 0 && (
          <details className={styles.archived} open={archived.some((room) => path === `/rooms/${room.id}`)}>
            <summary>
              <IconChevronRight size={16} />
              <span>アーカイブ済み</span>
            </summary>
            <ul className={styles.list}>{archived.map(roomLink)}</ul>
          </details>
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
        {isAdmin && (
          <Link href="/settings" onClick={onClose} aria-current={path === "/settings" ? "page" : undefined} className={styles.link}>
            <IconSettings size={18} />
            <span className={styles.name}>設定</span>
          </Link>
        )}
      </div>
      {createRoom.dialog}
      <PeoplePicker
        title="DM を始める"
        open={startingDm}
        onClose={() => setStartingDm(false)}
        people={(state.participants ?? []).filter(({ id, disabled }) => !disabled && id !== state.me?.id)}
        action="開く"
        onPick={async (participant) => {
          const failure = await openDm(participant);
          if (failure) return failure;
          setStartingDm(false);
          onClose?.();
          return null;
        }}
        empty="他の参加者はまだいません。"
      />
    </nav>
  );
};
