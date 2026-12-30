import type { CreateParticipantInput, UpdateParticipantInput, UpdateProfileInput } from "../participants/participants";
import type { UpdateRoomInput } from "../rooms/rooms";
import type { UpdateSettingsInput } from "../settings/settings";
import type { InferInput } from "valibot";
import type { AttachmentView } from "../attachments/attachments";
import type { Diagnosis } from "./connection";
import type { Outcome, ParticipantView, Room, Rooms, Settings } from "./types";

/** 返事のない通信をいつまでも待つと、繋ぎ直しや一覧の取り直しが止まってしまう。 */
const TIMEOUT_MS = 10_000;

const request = async <T extends object>(method: string, path: string, body?: object): Promise<Outcome<T>> => {
  try {
    const response = await fetch(`/human/api${path}`, {
      method,
      // ログインが切れていると、Access が別のドメインのログイン画面へ転送する。追いかけずに、切れたと判断する。
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (response.type === "opaqueredirect") return { ok: false, error: "unauthenticated" };
    return await response.json();
  } catch {
    return { ok: false, error: "disconnected" };
  }
};

export const api = {
  rooms: () => request<Rooms>("GET", "/rooms"),
  participants: () => request<{ participants: ParticipantView[] }>("GET", "/participants"),
  createRoom: (name: string) => request<{ room: Pick<Room, "id"> }>("POST", "/rooms", { name }),
  updateRoom: (id: string, changes: Omit<InferInput<typeof UpdateRoomInput>, "roomId">) => request("PATCH", `/rooms/${id}`, changes),
  settings: () => request<{ settings: Settings }>("GET", "/settings"),
  updateSettings: (changes: InferInput<typeof UpdateSettingsInput>) => request<{ settings: Settings }>("PATCH", "/settings", changes),
  openDm: (participantId: string) => request<{ roomId: string }>("POST", "/dms", { participantId }),
  setMember: (roomId: string, participantId: string, member: boolean) =>
    request(member ? "PUT" : "DELETE", `/rooms/${roomId}/members/${participantId}`),
  createParticipant: (input: InferInput<typeof CreateParticipantInput>) =>
    request<{ participant: Pick<ParticipantView, "id"> }>("POST", "/participants", input),
  updateParticipant: (id: string, changes: Omit<InferInput<typeof UpdateParticipantInput>, "participantId">) =>
    request("PATCH", `/participants/${id}`, changes),
  updateProfile: (id: string, changes: Omit<InferInput<typeof UpdateProfileInput>, "participantId">) =>
    request("PATCH", `/participants/${id}/profile`, changes),
  issueToken: (id: string, label?: string) => request<{ id: string; token: string }>("POST", `/participants/${id}/tokens`, { label }),
  revokeToken: (tokenId: string) => request("DELETE", `/tokens/${tokenId}`),
};

/** 添付の中身を送る。大きなファイルもあるので、ほかの通信より長く待つ。 */
const UPLOAD_TIMEOUT_MS = 120_000;

export const uploadFile = async (file: File): Promise<Outcome<{ attachment: AttachmentView }>> => {
  try {
    const response = await fetch(`/human/api/files?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file,
    });
    if (response.type === "opaqueredirect") return { ok: false, error: "unauthenticated" };
    return await response.json();
  } catch {
    return { ok: false, error: "disconnected" };
  }
};

/** 添付の中身の URL。画面からは、ログインの cookie が付くのでそのまま開ける。 */
export const fileUrl = (attachmentId: string) => `/human/api/files/${attachmentId}`;

/** WebSocket が繋がらない理由を、HTTP で調べる。ブラウザは、upgrade が失敗したときのステータスを教えてくれないため。 */
export const diagnose = async (): Promise<Diagnosis> => {
  const result = await api.rooms();
  if (result.ok) return "retry";
  if (result.error === "unauthenticated") return "signed_out";
  return result.error === "forbidden" ? "disabled" : "retry";
};
