import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import styles from "./index.module.css";

type Props = {
  open: boolean;
  onClose: () => void;
  side: "left" | "right";
  label: string;
  children: ReactNode;
};

/** 狭い画面で、端から引き出す面。外側を押しても閉じる。閉じるボタンは、中身の側で `DrawerClose` を置く。 */
export const Drawer = ({ open, onClose, side, label, children }: Props) => (
  <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
    <Dialog.Portal>
      <Dialog.Backdrop className={styles.backdrop} />
      <Dialog.Popup aria-label={label} className={`${styles.drawer} ${styles[side]}`}>
        {children}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
);

export const DrawerClose = Dialog.Close;
