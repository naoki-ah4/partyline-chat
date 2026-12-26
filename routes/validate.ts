import { vValidator } from "@hono/valibot-validator";
import type { ValidationTargets } from "hono";
import type { GenericSchema } from "valibot";

/** 入力を valibot で検証する。合わなければ、他の失敗と同じ形で 400 を返す。 */
export const validate = <Target extends keyof ValidationTargets, Schema extends GenericSchema>(target: Target, schema: Schema) =>
  vValidator(target, schema, (result, c) => {
    if (result.success) return;
    const issues = result.issues.map((issue) => ({
      path: issue.path?.map((item) => String(item.key)).join("."),
      message: issue.message,
    }));
    return c.json({ ok: false, error: "invalid", issues }, 400);
  });
