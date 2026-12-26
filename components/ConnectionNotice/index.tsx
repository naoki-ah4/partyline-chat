import { useChat } from "../../chat/context";
import styles from "./index.module.css";

/** 繋がっていないときだけ出す帯。 */
export const ConnectionNotice = () => {
  const { state } = useChat();
  const signedOut = state.signedOut || state.status === "signed_out";
  if (!signedOut && (state.status === "online" || state.status === "connecting")) return null;

  return (
    <div role="status" className={styles.notice}>
      {state.status === "offline" && !signedOut && "接続が切れた。繋ぎ直している。"}
      {state.status === "disabled" && "この参加者は無効にされている。admin に確認を。"}
      {signedOut && (
        <>
          ログインが切れた。
          <button type="button" onClick={() => location.reload()}>
            ログインし直す
          </button>
        </>
      )}
    </div>
  );
};
