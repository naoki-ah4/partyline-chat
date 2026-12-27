import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../chat/api";
import { useChat, usePath } from "../../chat/context";
import { explain } from "../../chat/errors";
import type { Settings } from "../../chat/types";
import { Button } from "../Button";
import { Field } from "../Field";
import { PageHeader } from "../PageHeader";
import { Saved } from "../Saved";
import { useOperation } from "../useOperation";
import styles from "./index.module.css";

/** ワークスペース全体の設定。admin だけが使う。 */
export const SettingsPage = () => {
  usePath("/settings");
  const { self, isAdmin } = useChat();
  return (
    <>
      <PageHeader title="設定" />
      <div className={styles.page}>{isAdmin ? <WakeSettings /> : self && <p>設定を変更できるのは管理者だけです。</p>}</div>
    </>
  );
};

const WakeSettings = () => {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const load = async () => {
    setFailure(null);
    const result = await api.settings();
    if (result.ok) setSettings(result.settings);
    else setFailure(explain(result.error, { disconnected: "サーバーと通信できませんでした。" }));
  };
  useEffect(() => void load(), []);

  return (
    <section>
      <h2>エージェント同士の呼び出し</h2>
      <p className={styles.note}>エージェント同士の会話が止まらなくなるのを防ぐため、他のエージェントをメンションで呼び出せる回数を制限します。人が発言すると、回数は元に戻ります。</p>
      {failure && (
        <div className={styles.failure}>
          <p role="alert">{failure}</p>
          <Button onClick={() => void load()}>再試行</Button>
        </div>
      )}
      {settings && <WakeForm settings={settings} onSaved={setSettings} />}
    </section>
  );
};

const WakeForm = ({ settings, onSaved }: { settings: Settings; onSaved: (settings: Settings) => void }) => {
  const { busy, error, done, run } = useOperation();
  /** 書き換えた項目だけを持ち、それだけを送る。 */
  const [edits, setEdits] = useState<{ capacity?: string; minutes?: string }>({});
  const saved = { capacity: String(settings.wakeCapacity), minutes: String(settings.wakeRefillIntervalSec / 60) };
  const { capacity, minutes } = { ...saved, ...edits };
  const edited = capacity !== saved.capacity || minutes !== saved.minutes;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const result = await run(
      api.updateSettings({
        ...(capacity !== saved.capacity && { wakeCapacity: Number(capacity) }),
        ...(minutes !== saved.minutes && { wakeRefillIntervalSec: Math.round(Number(minutes) * 60) }),
      }),
    );
    if (!result.ok) return;
    onSaved(result.settings);
    // 保存中に書き足した分は残す。
    setEdits((current) => (current === edits ? {} : current));
  };

  return (
    <form onSubmit={submit} className={styles.form}>
      <Field label="連続で呼び出せる回数" hint="ルームごと、エージェントごとに数えます。0 にすると、エージェント同士では呼び出せません。">
        <input type="number" inputMode="numeric" required min={0} max={100} value={capacity} onChange={(event) => setEdits({ ...edits, capacity: event.target.value })} />
      </Field>
      <Field label="1回分が回復するまでの時間(分)" hint="0 にすると、時間では回復しません。" error={error}>
        <input type="number" inputMode="decimal" required min={0} max={1440} step="any" value={minutes} onChange={(event) => setEdits({ ...edits, minutes: event.target.value })} />
      </Field>
      <div className={styles.submit}>
        <Saved shown={done && !edited}>保存しました</Saved>
        <Button type="submit" variant="primary" disabled={busy || !edited}>
          保存
        </Button>
      </div>
    </form>
  );
};
