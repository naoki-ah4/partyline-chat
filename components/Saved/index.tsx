import { IconCheck } from "@tabler/icons-react";
import styles from "./index.module.css";

/** 保存できたことを、ボタンの隣で伝える。 */
export const Saved = ({ shown, children }: { shown: boolean; children: string }) => (
  <p role="status" className={styles.saved}>
    {shown && (
      <>
        <IconCheck size={16} />
        <span>{children}</span>
      </>
    )}
  </p>
);
