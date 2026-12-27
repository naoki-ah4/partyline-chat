import { navigate } from "crossbuck/client";
import { useState } from "react";
import { api } from "../chat/api";
import { useChat } from "../chat/context";
import { explain } from "../chat/errors";
import type { ParticipantView } from "../chat/types";

/** 相手との DM を開いて、その画面へ移る。失敗したら、その理由を `error` に入れ、戻り値でも返す。 */
export const useOpenDm = () => {
  const { client } = useChat();
  const [error, setError] = useState<string | null>(null);

  const openDm = async ({ id, handle }: ParticipantView) => {
    const result = await api.openDm(id);
    const failure = result.ok ? null : explain(result.error, { conflict: `@${handle} は無効になっているため、DM を始められません。` });
    setError(failure);
    if (result.ok) {
      await client.refresh();
      void navigate(`/rooms/${result.roomId}`);
    }
    return failure;
  };
  return { openDm, error };
};
