import { useChat } from "../../chat/context";
import styles from "./index.module.css";

/** 繋がっていないときだけ出す帯。 */
export const ConnectionNotice = () => {
  const { state } = useChat();
  const signedOut = state.signedOut || state.status === "signed_out";
  if (!signedOut && (state.status === "online" || state.status === "connecting")) return null;

  return (
    <div role="status" className={styles.notice}>
      {state.status === "offline" && !signedOut && "接続が切れました。再接続しています…"}
      {state.status === "disabled" && "このアカウントは無効になっています。管理者にお問い合わせください。"}
      {signedOut && (
        <>
          ログインの有効期限が切れました。
          <button type="button" onClick={() => location.reload()}>
            再ログイン
          </button>
        </>
      )}
    </div>
  );
};
