import { Link, navigate } from "crossbuck/client";
import { useState, type FormEvent, type KeyboardEvent } from "react";
import { api } from "../../chat/api";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import { isComposing } from "../../chat/ime";
import type { Room } from "../../chat/types";
import styles from "./index.module.css";

export const Sidebar = ({ onNavigate }: { onNavigate: () => void }) => {
  const { state, client, self, isAdmin, path } = useChat();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rooms = (state.rooms ?? []).filter((room) => !room.archived);

  const toggleAll = async () => {
    setError(null);
    const result = await client.control(state.paused ? "resume" : "pause", null);
    if (!result.ok) setError(explain(result.error));
  };

  const roomLink = (room: Room) => (
    <li key={room.id}>
      <Link href={`/rooms/${room.id}`} onClick={onNavigate} aria-current={path === `/rooms/${room.id}` ? "page" : undefined} className={styles.link}>
        <span className={styles.name}>{room.name}</span>
        {room.paused && <span className={styles.paused}>停止中</span>}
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
      <p className={styles.brand}>partyline</p>
      <div className={styles.scroll}>
        <ul className={styles.list}>{joined.map(roomLink)}</ul>
        {others.length > 0 && (
          <>
            <h2 className={styles.heading}>未参加のルーム</h2>
            <ul className={styles.list}>{others.map(roomLink)}</ul>
          </>
        )}
        {isAdmin &&
          (creating ? (
            <CreateRoomForm
              onClose={() => setCreating(false)}
              onCreated={(roomId) => {
                setCreating(false);
                onNavigate();
                void navigate(`/rooms/${roomId}`);
              }}
            />
          ) : (
            <button type="button" className={styles.create} onClick={() => setCreating(true)}>
              ルームを作成
            </button>
          ))}
      </div>
      <div className={styles.footer}>
        <Link href="/participants" onClick={onNavigate} aria-current={path === "/participants" ? "page" : undefined} className={styles.link}>
          <span className={styles.name}>参加者</span>
          {self && <span className={styles.self}>@{self.handle}</span>}
        </Link>
        {state.paused ? (
          <>
            <p className={styles.stopped}>全ルームを停止中</p>
            {isAdmin && (
              <button type="button" onClick={toggleAll}>
                全ルームを再開
              </button>
            )}
          </>
        ) : (
          <button type="button" className={styles.stop} onClick={toggleAll} disabled={state.status !== "online"}>
            全ルームを停止
          </button>
        )}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </div>
    </nav>
  );
};

const CreateRoomForm = ({ onClose, onCreated }: { onClose: () => void; onCreated: (roomId: string) => void }) => {
  const { client } = useChat();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const result = await api.createRoom(name);
    setBusy(false);
    if (!result.ok) {
      setError(explain(result.error, { conflict: "同じ名前のルームがすでにあります。", invalid: "ルーム名は1〜64文字で入力してください。" }));
      return;
    }
    await client.refresh();
    onCreated(result.room.id);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    // レイアウトも Escape で一覧を閉じるので、ここで処理したことを伝える。
    event.preventDefault();
    // 変換の取り消しでは閉じない。
    if (!isComposing(event)) onClose();
  };

  return (
    <form onSubmit={submit} className={styles.form} onKeyDown={onKeyDown}>
      <input aria-label="ルーム名" placeholder="ルーム名" autoFocus required maxLength={64} value={name} onChange={(event) => setName(event.target.value)} />
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <div className={styles.formButtons}>
        <button type="submit" disabled={busy}>
          作成
        </button>
        <button type="button" onClick={onClose}>
          キャンセル
        </button>
      </div>
    </form>
  );
};
