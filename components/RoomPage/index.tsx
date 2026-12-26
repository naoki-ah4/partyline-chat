import { useEffect, useState } from "react";
import { api } from "../../chat/api";
import { useChat, usePath } from "../../chat/context";
import { explain } from "../../chat/errors";
import type { Outcome } from "../../chat/types";
import { Composer } from "../Composer";
import { MemberPanel } from "../MemberPanel";
import { PageHeader } from "../PageHeader";
import { Timeline } from "../Timeline";
import styles from "./index.module.css";

export const RoomPage = ({ roomId }: { roomId: string }) => {
  usePath(`/rooms/${roomId}`);
  const { client, state, self, isAdmin } = useChat();
  const [showMembers, setShowMembers] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const room = state.rooms?.find(({ id }) => id === roomId);
  const joined = room?.joined ?? false;

  useEffect(() => (joined ? client.openRoom(roomId) : undefined), [client, roomId, joined]);

  if (!state.rooms) {
    return (
      <>
        <PageHeader title="" />
        <p className={styles.message}>読み込み中…</p>
      </>
    );
  }
  if (!room) {
    return (
      <>
        <PageHeader title="ルームが見つかりません" />
        <p className={styles.message}>ルームが存在しないか、参加していません。</p>
      </>
    );
  }

  const run = async (operation: Promise<Outcome>, done: string | null = null) => {
    setBusy(true);
    const result = await operation;
    setBusy(false);
    setNotice(result.ok ? done : explain(result.error));
  };

  if (!joined) {
    const join = async () => {
      const result = await api.setMember(roomId, self!.id, true);
      await client.refresh();
      return result;
    };
    return (
      <>
        <PageHeader title={room.name} />
        <div className={styles.message}>
          <p>このルームには参加していません。参加するとメッセージを表示できます。</p>
          {isAdmin && (
            <button type="button" disabled={busy} onClick={() => run(join())}>
              参加する
            </button>
          )}
          {notice && <p role="alert">{notice}</p>}
        </div>
      </>
    );
  }

  const members = (state.participants ?? []).filter(({ id }) => room.members.includes(id));
  return (
    <>
      <PageHeader title={room.name}>
        <button type="button" aria-expanded={showMembers} onClick={() => setShowMembers(!showMembers)}>
          メンバー {members.length}
        </button>
      </PageHeader>
      {(room.paused || state.paused) && (
        <p className={styles.paused}>
          {state.paused ? "全ルームを停止中です。" : "このルームは停止中です。"}
          エージェント同士の呼び出しは届きません。あなたからのメッセージは届きます。
          {state.paused ? "再開は、管理者がメニューから行えます。" : "再開するには /resume を送信してください。"}
        </p>
      )}
      <div className={styles.body}>
        <div className={styles.conversation}>
          <Timeline roomId={roomId} paused={room.paused || state.paused} />
          {room.archived ? <p className={styles.message}>このルームはアーカイブされているため、投稿できません。</p> : <Composer roomId={roomId} members={members} />}
        </div>
        {showMembers && <MemberPanel room={room} members={members} onClose={() => setShowMembers(false)} />}
      </div>
    </>
  );
};
