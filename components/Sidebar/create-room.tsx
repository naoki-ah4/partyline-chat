import { navigate } from "crossbuck/client";
import { useState } from "react";
import { api } from "../../chat/api";
import { useChat } from "../../chat/context";
import { Dialog } from "../Dialog";
import { RoomNameForm } from "../RoomNameForm";

/** ルームを作成するダイアログ。`dialog` を画面に置き、`open` で開く。作成したら、そのルームへ移る。 */
export const useCreateRoom = (onCreated?: () => void) => {
  const { client } = useChat();
  const [isOpen, setOpen] = useState(false);
  const close = () => setOpen(false);

  const create = async (name: string) => {
    const result = await api.createRoom(name);
    if (!result.ok) return result;
    await client.refresh();
    close();
    onCreated?.();
    void navigate(`/rooms/${result.room.id}`);
    return result;
  };

  const dialog = (
    <Dialog open={isOpen} onClose={close} title="ルームを作成">
      <RoomNameForm action="作成" submit={create} />
    </Dialog>
  );
  return { dialog, open: () => setOpen(true) };
};
