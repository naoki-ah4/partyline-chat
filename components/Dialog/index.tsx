import { Dialog as Base } from "@base-ui/react/dialog";
import { IconX } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { IconButton } from "../IconButton";
import styles from "./index.module.css";

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
};

/** 入力のためのダイアログ。書きかけを失わないように、外側を押しても閉じない。 */
export const Dialog = ({ open, onClose, title, children }: Props) => (
  <Base.Root open={open} onOpenChange={(next) => !next && onClose()} disablePointerDismissal>
    <Base.Portal>
      <Base.Backdrop className={styles.backdrop} />
      <Base.Popup className={styles.dialog}>
        <div className={styles.head}>
          <Base.Title className={styles.title}>{title}</Base.Title>
          <Base.Close
            render={
              <IconButton label="閉じる">
                <IconX size={20} />
              </IconButton>
            }
          />
        </div>
        <div className={styles.body}>{children}</div>
      </Base.Popup>
    </Base.Portal>
  </Base.Root>
);
