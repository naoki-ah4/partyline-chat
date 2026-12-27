import { IconLoader2 } from "@tabler/icons-react";
import { useChat } from "../../chat/context";
import styles from "./index.module.css";

/** このルームで作業しているエージェント。いなければ何も出さない。 */
export const WorkingNotice = ({ roomId }: { roomId: string }) => {
  const { state } = useChat();
  const names = (state.working[roomId] ?? []).flatMap((id) => state.participants?.find((participant) => participant.id === id)?.displayName ?? []);
  return (
    <div role="status" className={styles.area}>
      {names.length > 0 && (
        <p className={styles.notice}>
          <IconLoader2 size={16} className={styles.spinner} />
          <span>{names.join("、")} が作業中</span>
        </p>
      )}
    </div>
  );
};
