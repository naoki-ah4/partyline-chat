import type { Context } from "hono";
import * as v from "valibot";
import { CreateAttachmentInput } from "../attachments/attachments";
import { INLINE_TYPES } from "../attachments/inline";
import type { Credential } from "../auth/credential";
import { Ulid } from "../db/ids";
import { fail } from "../result";
import { getWorkspace } from "../workspace";
import { respond } from "./respond";
import { validate } from "./validate";

// 添付の中身は Durable Object を通さず、Worker が R2 と直接やり取りする。R2 のキーは添付の ID。

type FilesEnv = { Bindings: Env; Variables: { credential: Credential } };

export const fileParam = validate("param", v.object({ attachmentId: Ulid }));
export const uploadQuery = validate("query", v.object({ name: CreateAttachmentInput.entries.filename }));

/**
 * 本文をそのままファイルの中身として受け取る。名前はクエリの `name`、種類は Content-Type で渡す。
 * 大きさを先に確かめるので、Content-Length がなければ受け付けない。
 */
export const upload = async (c: Context<FilesEnv, string, { out: { query: { name: string } } }>) => {
  const length = c.req.header("Content-Length");
  const size = length && /^\d{1,15}$/.test(length) ? Number(length) : null;
  const body = c.req.raw.body;
  if (size === null || !body) return respond(c, fail("invalid"));

  const workspace = getWorkspace(c.env);
  const created = await workspace.createAttachment(c.var.credential, {
    filename: c.req.valid("query").name,
    contentType: c.req.header("Content-Type")?.slice(0, 255) || "application/octet-stream",
    size,
  });
  if (!created.ok) return respond(c, created);
  const { attachment } = created;

  // 申告と違う長さの本文は、R2 に置くところで失敗する。流し込む側の失敗はそちらで分かるので、ここでは拾うだけにする。
  const { readable, writable } = new FixedLengthStream(size);
  const piping = body.pipeTo(writable).catch(() => {});
  try {
    await c.env.FILES.put(attachment.id, readable, { httpMetadata: { contentType: attachment.contentType } });
    await piping;
  } catch (error) {
    console.error(error);
    await workspace.discardAttachment(c.var.credential, { attachmentId: attachment.id });
    return respond(c, fail("invalid"));
  }
  return c.json({ ok: true, attachment });
};

/** 添付の中身を返す。読めるかどうかは Durable Object が決める。 */
export const download = async (c: Context<FilesEnv, string, { out: { param: { attachmentId: string } } }>) => {
  const found = await getWorkspace(c.env).getAttachment(c.var.credential, c.req.valid("param"));
  if (!found.ok) return respond(c, found);
  const { attachment } = found;

  const object = await c.env.FILES.get(attachment.id);
  if (!object) return respond(c, fail("not_found"));

  const inline = INLINE_TYPES.has(attachment.contentType);
  return new Response(object.body, {
    headers: {
      // 画面で開いてよい種類だけ、その種類で返す。それ以外は、ブラウザに解釈させない。
      "Content-Type": inline ? attachment.contentType : "application/octet-stream",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(attachment.filename)}`,
      "Content-Length": String(object.size),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      // 中身は変わらない。メンバーから外れた人の手元に残らないよう、共有のキャッシュには置かせない。
      "Cache-Control": "private, max-age=86400",
    },
  });
};
