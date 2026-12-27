import { useState } from "react";
import { useChat } from "../chat/context";
import { explain } from "../chat/errors";
import type { Outcome, Reason } from "../chat/types";

/** 保存などの操作を実行し、その結果を操作の近くに出す。 */
export const useOperation = () => {
  const { client } = useChat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const run = async <T extends object>(operation: Promise<Outcome<T>>, overrides?: Partial<Record<Reason, string>>) => {
    setBusy(true);
    setDone(false);
    const result = await operation;
    if (result.ok) await client.refresh();
    setBusy(false);
    setDone(result.ok);
    setError(result.ok ? null : explain(result.error, overrides));
    return result;
  };
  return { busy, error, done, run };
};
