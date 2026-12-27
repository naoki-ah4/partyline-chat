import { navigate } from "crossbuck/client";
import { useState, type FormEvent } from "react";
import { api } from "../../chat/api";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { Field } from "../Field";
import styles from "./index.module.css";

/** ルームを作成するダイアログ。`dialog` を画面に置き、`open` で開く。作成したら、そのルームへ移る。 */
export const useCreateRoom = (onCreated?: () => void) => {
  const [isOpen, setOpen] = useState(false);
  const close = () => setOpen(false);
  const dialog = (
    <Dialog open={isOpen} onClose={close} title="ルームを作成">
      <CreateRoomForm
        onCreated={(roomId) => {
          close();
          onCreated?.();
          void navigate(`/rooms/${roomId}`);
        }}
      />
    </Dialog>
  );
  return { dialog, open: () => setOpen(true) };
};

const CreateRoomForm = ({ onCreated }: { onCreated: (roomId: string) => void }) => {
  const { client } = useChat();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const result = await api.createRoom(name);
    if (result.ok) await client.refresh();
    setBusy(false);
    if (result.ok) onCreated(result.room.id);
    else setError(explain(result.error, { conflict: "同じ名前のルームがすでにあります。", invalid: "ルーム名は1〜64文字で入力してください。" }));
  };

  return (
    <form onSubmit={submit} className={styles.form}>
      <Field label="ルーム名" error={error}>
        <input autoFocus required maxLength={64} autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Button type="submit" variant="primary" disabled={busy}>
        作成
      </Button>
    </form>
  );
};
