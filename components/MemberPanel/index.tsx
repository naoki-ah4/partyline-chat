import { IconDoorExit, IconUserMinus, IconUserPlus, IconX } from "@tabler/icons-react";
import { useState } from "react";
import { api } from "../../chat/api";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import type { ParticipantView, Room } from "../../chat/types";
import { ActionMenu } from "../ActionMenu";
import { useConfirm } from "../Dialog/confirm";
import { DrawerClose } from "../Drawer";
import { IconButton } from "../IconButton";
import { Person } from "../Person";
import { AddMembersDialog } from "./add-members";
import styles from "./index.module.css";

type Props = { room: Room; members: ParticipantView[]; /** 引き出しの中に出しているか。閉じるボタンを付ける。 */ inDrawer: boolean };

/** ルームのメンバー。admin は、ここで追加したりキックしたりする。 */
export const MemberPanel = ({ room, members, inDrawer }: Props) => {
  const { client, state, isAdmin } = useChat();
  const [adding, setAdding] = useState(false);
  const { dialog, confirm } = useConfirm();

  const setMember = async (participant: ParticipantView, member: boolean) => {
    const result = await api.setMember(room.id, participant.id, member);
    await client.refresh();
    return result.ok ? null : explain(result.error);
  };

  const removal = (member: ParticipantView) =>
    member.id === state.me?.id
      ? { label: "退出", icon: <IconDoorExit size={18} />, title: `「${room.name}」から退出しますか?` }
      : { label: "キック", icon: <IconUserMinus size={18} />, title: `@${member.handle} をキックしますか?` };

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
      <ul className={styles.list}>
        {members.map((member) => {
          const { label, icon, title } = removal(member);
          return (
            <Person key={member.id} participant={member} facts={[member.disabled && "無効"]}>
              {isAdmin && (
                <ActionMenu
                  label={`@${member.handle} の操作`}
                  actions={[
                    {
                      label,
                      icon,
                      danger: true,
                      onSelect: () =>
                        confirm({
                          title,
                          description: "このルームのメッセージを読めなくなります。後からもう一度追加できます。",
                          action: label,
                          danger: true,
                          run: () => setMember(member, false),
                        }),
                    },
                  ]}
                />
              )}
            </Person>
          );
        })}
      </ul>
      {dialog}
      <AddMembersDialog room={room} open={adding} onClose={() => setAdding(false)} onAdd={(participant) => setMember(participant, true)} />
    </div>
  );
};
