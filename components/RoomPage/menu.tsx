import { IconArchive, IconArchiveOff, IconPencil } from "@tabler/icons-react";
import { useState } from "react";
import { api } from "../../chat/api";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import type { Room } from "../../chat/types";
import { ActionMenu } from "../ActionMenu";
import { Dialog } from "../Dialog";
import { useConfirm } from "../Dialog/confirm";
import { RoomNameForm } from "../RoomNameForm";

/** ルームの名前の変更とアーカイブ。admin にだけ出す。 */
export const RoomMenu = ({ room }: { room: Extract<Room, { kind: "room" }> }) => {
  const { client, isAdmin } = useChat();
  const [renaming, setRenaming] = useState(false);
  const { dialog, confirm } = useConfirm();
  if (!isAdmin) return null;

  const update = async (changes: Parameters<typeof api.updateRoom>[1]) => {
    const result = await api.updateRoom(room.id, changes);
    if (result.ok) await client.refresh();
    return result;
  };
  const archive = async (archived: boolean) => {
    const result = await update({ archived });
    return result.ok ? null : explain(result.error);
  };

  return (
    <>
      <ActionMenu
        label="ルームの操作"
        actions={[
          { label: "名前を変更", icon: <IconPencil size={18} />, onSelect: () => setRenaming(true) },
          room.archived
            ? {
                label: "アーカイブを解除",
                icon: <IconArchiveOff size={18} />,
                onSelect: () => confirm({ title: `「${room.name}」のアーカイブを解除しますか?`, action: "解除", run: () => archive(false) }),
              }
            : {
                label: "アーカイブ",
                icon: <IconArchive size={18} />,
                onSelect: () =>
                  confirm({
                    title: `「${room.name}」をアーカイブしますか?`,
                    description: "新しい投稿ができなくなります。これまでのメッセージは残り、後から解除できます。",
                    action: "アーカイブ",
                    run: () => archive(true),
                  }),
              },
        ]}
      />
      <Dialog open={renaming} onClose={() => setRenaming(false)} title="ルーム名を変更">
        <RoomNameForm
          initial={room.name}
          action="変更"
          submit={async (name) => {
            const result = await update({ name });
            if (result.ok) setRenaming(false);
            return result;
          }}
        />
      </Dialog>
      {dialog}
    </>
  );
};
