import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useRef, useState } from "react";
import { Button } from "../Button";
import styles from "./index.module.css";

type Request = {
  title: string;
  description?: string;
  /** 実行するボタンの名前。 */
  action: string;
  danger?: boolean;
  /** 失敗したら、その理由を返す。ダイアログを開いたまま表示する。 */
  run: () => Promise<string | null>;
};

/** 実行する前に確かめるダイアログ。`dialog` を画面に置き、`confirm` で開く。 */
export const useConfirm = () => {
  const [open, setOpen] = useState(false);
  /** 閉じる動きの間も表示し続けるので、閉じても消さない。 */
  const [request, setRequest] = useState<Request | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  const confirm = (next: Request) => {
    setRequest(next);
    setError(null);
    setOpen(true);
  };

  const run = async () => {
    setBusy(true);
    const failure = await request!.run();
    setBusy(false);
    setError(failure);
    if (!failure) setOpen(false);
  };

  const dialog = (
    <AlertDialog.Root open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <AlertDialog.Portal>
        {/* 他のダイアログや引き出しの上に開いたときは、指定しないと背景が出ない。 */}
        <AlertDialog.Backdrop forceRender className={styles.backdrop} />
        <AlertDialog.Popup initialFocus={cancel} className={`${styles.dialog} ${styles.confirm}`}>
          <AlertDialog.Title className={styles.title}>{request?.title}</AlertDialog.Title>
          {request?.description && <AlertDialog.Description className={styles.description}>{request.description}</AlertDialog.Description>}
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          <div className={styles.buttons}>
            <Button ref={cancel} disabled={busy} onClick={() => setOpen(false)}>
              キャンセル
            </Button>
            <Button variant={request?.danger ? "danger" : "primary"} disabled={busy} onClick={() => void run()}>
              {request?.action}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
  return { dialog, confirm };
};
