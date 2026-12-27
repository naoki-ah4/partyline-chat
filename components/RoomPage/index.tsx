import { IconHash, IconUsers } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { api } from "../../chat/api";
import { useChat, usePath } from "../../chat/context";
import { explain } from "../../chat/errors";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { Composer } from "../Composer";
import { Drawer } from "../Drawer";
import { IconButton } from "../IconButton";
import { MemberPanel } from "../MemberPanel";
import { PageHeader } from "../PageHeader";
import { Timeline } from "../Timeline";
import { useNarrow } from "../useNarrow";
import { WorkingNotice } from "../WorkingNotice";
import { RoomMenu } from "./menu";
import styles from "./index.module.css";

export const RoomPage = ({ roomId }: { roomId: string }) => {
  usePath(`/rooms/${roomId}`);
  const { client, state, self, isAdmin } = useChat();
  const [showMembers, setShowMembers] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const room = state.rooms?.find(({ id }) => id === roomId);
  const joined = room?.joined ?? false;
  /** メンバーを横に並べると、会話が狭くなりすぎる幅か。そのときは引き出しで出す。 */
  const narrow = useNarrow(1000);

  useEffect(() => (joined ? client.openRoom(roomId) : undefined), [client, roomId, joined]);
  // 並べて出していたものが、幅を縮めただけで会話を覆わないように。
  useEffect(() => setShowMembers(false), [narrow]);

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

  if (room.kind === "dm") {
    const peer = state.participants?.find(({ id }) => id === room.peerId);
    return (
      <>
        <PageHeader title={peer?.displayName ?? ""} icon={peer && <Avatar handle={peer.handle} participant={peer} small />} paused={state.paused && "全ルーム停止中"} />
        <Timeline key={roomId} roomId={roomId} writable={!!peer && !peer.disabled} />
        <WorkingNotice roomId={roomId} />
        {peer?.disabled ? <p className={styles.message}>相手が無効になっているため、送信できません。</p> : <Composer roomId={roomId} members={peer ? [peer] : []} dm />}
      </>
    );
  }

  if (!joined) {
    const join = async () => {
      setBusy(true);
      const result = await api.setMember(roomId, self!.id, true);
      await client.refresh();
      setBusy(false);
      setError(result.ok ? null : explain(result.error));
    };
    return (
      <>
        <PageHeader title={room.name} icon={<IconHash size={20} />}>
          <RoomMenu room={room} />
        </PageHeader>
        <div className={styles.message}>
          <p>このルームには参加していません。参加するとメッセージを表示できます。</p>
          {isAdmin && (
            <Button variant="primary" disabled={busy} onClick={() => void join()}>
              参加
            </Button>
          )}
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
        </div>
      </>
    );
  }

  const members = (state.participants ?? []).filter(({ id }) => room.members.includes(id));
  const panel = <MemberPanel room={room} members={members} inDrawer={narrow} />;
  return (
    <>
      <PageHeader title={room.name} icon={<IconHash size={20} />} paused={state.paused ? "全ルーム停止中" : room.paused && "停止中"}>
        <IconButton label={`メンバー(${members.length}人)`} aria-expanded={showMembers} onClick={() => setShowMembers(!showMembers)}>
          <IconUsers size={20} />
          <span>{members.length}</span>
        </IconButton>
        <RoomMenu room={room} />
      </PageHeader>
      <div className={styles.body}>
        <div className={styles.conversation}>
          <Timeline key={roomId} roomId={roomId} writable={!room.archived} />
          <WorkingNotice roomId={roomId} />
          {room.archived ? <p className={styles.message}>このルームはアーカイブされているため、投稿できません。</p> : <Composer roomId={roomId} members={members} dm={false} />}
        </div>
        {showMembers && !narrow && (
          <aside aria-label="メンバー" className={styles.members}>
            {panel}
          </aside>
        )}
      </div>
      <Drawer open={showMembers && narrow} onClose={() => setShowMembers(false)} side="right" label="メンバー">
        {panel}
      </Drawer>
    </>
  );
};
