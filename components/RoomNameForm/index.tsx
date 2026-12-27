import { useState, type FormEvent } from "react";
import { explain } from "../../chat/errors";
import type { Outcome } from "../../chat/types";
import { Button } from "../Button";
import { Field } from "../Field";
import styles from "./index.module.css";

type Props = {
  initial?: string;
  /** 実行するボタンの名前。 */
  action: string;
  submit: (name: string) => Promise<Outcome>;
};

/** ルーム名を入力するフォーム。作成と、名前の変更に使う。成功したあとのことは `submit` で行う。 */
export const RoomNameForm = ({ initial = "", action, submit }: Props) => {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const result = await submit(name);
    setBusy(false);
    setError(result.ok ? null : explain(result.error, { conflict: "同じ名前のルームがすでにあります。", invalid: "ルーム名は1〜64文字で入力してください。" }));
  };

  return (
    <form onSubmit={onSubmit} className={styles.form}>
      <Field label="ルーム名" error={error}>
        <input autoFocus required maxLength={64} autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Button type="submit" variant="primary" disabled={busy || name.trim() === initial}>
        {action}
      </Button>
    </form>
  );
};
