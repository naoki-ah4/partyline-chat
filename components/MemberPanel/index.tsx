import { IconDoorExit, IconMessage, IconUserMinus, IconUserPlus, IconX } from "@tabler/icons-react";
import { useState } from "react";
import { api } from "../../chat/api";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import type { ParticipantView, Room } from "../../chat/types";
import { ActionMenu, type Action } from "../ActionMenu";
import { useConfirm } from "../Dialog/confirm";
import { DrawerClose } from "../Drawer";
import { IconButton } from "../IconButton";
import { PeoplePicker } from "../PeoplePicker";
import { Person } from "../Person";
import { useOpenDm } from "../useOpenDm";
import styles from "./index.module.css";

type Props = { room: Extract<Room, { kind: "room" }>; members: ParticipantView[]; /** 引き出しの中に出しているか。閉じるボタンを付ける。 */ inDrawer: boolean };

/** ルームのメンバー。ここから DM を開ける。admin は、追加したりキックしたりもできる。 */
export const MemberPanel = ({ room, members, inDrawer }: Props) => {
  const { client, state, isAdmin } = useChat();
  const [adding, setAdding] = useState(false);
  const { dialog, confirm } = useConfirm();
  const { openDm, error } = useOpenDm();

  const setMember = async (participant: ParticipantView, member: boolean) => {
    const result = await api.setMember(room.id, participant.id, member);
    await client.refresh();
    return result.ok ? null : explain(result.error);
  };

  const actionsFor = (member: ParticipantView): Action[] => {
    const own = member.id === state.me?.id;
    const removal = own ? "退出" : "キック";
    return [
      ...(own || member.disabled ? [] : [{ label: "DM を開く", icon: <IconMessage size={18} />, onSelect: () => void openDm(member) }]),
      ...(isAdmin
        ? [
            {
              label: removal,
              icon: own ? <IconDoorExit size={18} /> : <IconUserMinus size={18} />,
              danger: true,
              onSelect: () =>
                confirm({
                  title: own ? `「${room.name}」から退出しますか?` : `@${member.handle} をキックしますか?`,
                  description: "このルームのメッセージを読めなくなります。後からもう一度追加できます。",
                  action: removal,
                  danger: true,
                  run: () => setMember(member, false),
                }),
            },
          ]
        : []),
    ];
  };

  return (
    <div className={styles.panel}>
      <div className={styles.head}>
        <h2>メンバー</h2>
        {isAdmin && (
          <IconButton label="メンバーを追加" onClick={() => setAdding(true)}>
            <IconUserPlus size={20} />
          </IconButton>
        )}
        {inDrawer && (
          <DrawerClose
            render={
              <IconButton label="閉じる">
                <IconX size={20} />
              </IconButton>
            }
          />
        )}
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <ul className={styles.list}>
        {members.map((member) => {
          const actions = actionsFor(member);
          return (
            <Person key={member.id} participant={member} facts={[member.disabled && "無効"]}>
              {actions.length > 0 && <ActionMenu label={`@${member.handle} の操作`} actions={actions} />}
            </Person>
          );
        })}
      </ul>
      {dialog}
      {/* 続けて何人も追加できるように、追加しても閉じない。 */}
      <PeoplePicker
        title="メンバーを追加"
        open={adding}
        onClose={() => setAdding(false)}
        people={(state.participants ?? []).filter(({ id, disabled }) => !disabled && !room.members.includes(id))}
        action="追加"
        onPick={(participant) => setMember(participant, true)}
        empty="追加できる参加者はいません。"
      />
    </div>
  );
};
