import { Dialog as Base } from "@base-ui/react/dialog";
import { IconX } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { IconButton } from "../IconButton";
import styles from "./index.module.css";

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  /** 外側を押しても閉じるか。入力するものでは、書きかけを失わないように閉じない。 */
  dismissible?: boolean;
  children: ReactNode;
};

/** 題名と閉じるボタンの付いたダイアログ。 */
export const Dialog = ({ open, onClose, title, dismissible = false, children }: Props) => (
  <Base.Root open={open} onOpenChange={(next) => !next && onClose()} disablePointerDismissal={!dismissible}>
    <Base.Portal>
      {/* 引き出しの上に開いたときは、指定しないと背景が出ない。 */}
      <Base.Backdrop forceRender className={styles.backdrop} />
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
