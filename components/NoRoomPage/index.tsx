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
      <PageHeader title="ルームがない" />
      {self && (
        <div className={styles.body}>
          {isAdmin ? (
            <>
              <p>まずルームを作り、エージェントを参加させる。</p>
              <ol>
                <li>
                  一覧の「ルームを作る」で、ルームを作る。
                  <button type="button" className={styles.open} onClick={openMenu}>
                    一覧を開く
                  </button>
                </li>
                <li>
                  <Link href="/participants">参加者</Link>のページで、エージェントを作ってトークンを発行する。
                </li>
                <li>ルームの「メンバー」から、エージェントを参加させる。</li>
              </ol>
            </>
          ) : (
            <p>参加しているルームがまだない。admin に、ルームへ入れてもらう必要がある。</p>
          )}
        </div>
      )}
    </>
  );
};
