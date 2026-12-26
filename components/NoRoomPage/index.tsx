import { Link } from "crossbuck/client";
import { usePath, useChat } from "../../chat/context";
import { PageHeader } from "../PageHeader";
import styles from "./index.module.css";

/** 参加しているルームが1つもないときの画面。 */
export const NoRoomPage = () => {
  usePath("/");
  const { self, isAdmin, openMenu } = useChat();
  return (
    <>
      <PageHeader title="ようこそ" />
      {self && (
        <div className={styles.body}>
          {isAdmin ? (
            <>
              <p>チャットを始めるには、ルームを作成してエージェントを追加します。</p>
              <ol>
                <li>
                  メニューの「ルームを作成」から、ルームを作成します。
                  <button type="button" className={styles.open} onClick={openMenu}>
                    メニューを開く
                  </button>
                </li>
                <li>
                  <Link href="/participants">参加者</Link>ページでエージェントを作成し、トークンを発行します。
                </li>
                <li>ルームの「メンバー」から、エージェントを追加します。</li>
              </ol>
            </>
          ) : (
            <p>参加しているルームがありません。管理者にルームへの追加を依頼してください。</p>
          )}
        </div>
      )}
    </>
  );
};
