import { createContext, use, useEffect } from "react";
import type { ChatClient } from "./client";
import type { ChatState } from "./state";

type Chat = {
  client: ChatClient;
  state: ChatState;
  /** 今のページのパス。ページが `usePath` で伝える。 */
  path: string | null;
  setPath: (path: string) => void;
  /** 狭い画面で、ルームの一覧を開く。 */
  openMenu: () => void;
};

export const ChatContext = createContext<Chat | null>(null);

export const useChat = () => {
  const chat = use(ChatContext);
  if (!chat) throw new Error("ChatLayout の外では使えない");

  /** 自分の参加者の情報。権限は接続のときには届かないので、一覧から取る。 */
  const self = chat.state.participants?.find(({ id }) => id === chat.state.me?.id);
  return { ...chat, self, isAdmin: self?.role === "admin" };
};

/** ページが、自分のパスをレイアウトに伝える。レイアウトは URL を受け取らないため。 */
export const usePath = (path: string) => {
  const { setPath } = useChat();
  useEffect(() => setPath(path), [path, setPath]);
};
