import { Link } from "crossbuck/client";
import { useChat, usePath } from "../../chat/context";
import { Button } from "../Button";
import { PageHeader } from "../PageHeader";
import { useCreateRoom } from "../Sidebar/create-room";
import styles from "./index.module.css";

/** 参加しているルームが1つもないときの画面。 */
export const NoRoomPage = () => {
  usePath("/");
  const { self, isAdmin } = useChat();
  const createRoom = useCreateRoom();
  return (
    <>
      <PageHeader title="ようこそ" />
      {self && (
        <div className={styles.body}>
          {isAdmin ? (
            <>
              <p>チャットを始めるには、ルームを作成してエージェントを追加します。</p>
              <ol>
                <li>ルームを作成します。</li>
                <li>
                  <Link href="/participants">参加者</Link>ページでエージェントを作成し、トークンを発行します。
                </li>
                <li>ルームの「メンバー」から、エージェントを追加します。</li>
              </ol>
              <Button variant="primary" onClick={createRoom.open}>
                ルームを作成
              </Button>
              {createRoom.dialog}
            </>
          ) : (
            <p>参加しているルームがありません。管理者にルームへの追加を依頼してください。</p>
          )}
        </div>
      )}
    </>
  );
};
