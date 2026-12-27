import type { ReactNode } from "react";
import styles from "./index.module.css";

type Props = { label: string; hint?: string; error?: string | null; /** 入力欄を1つ置く。 */ children: ReactNode };

/** 名前と補足の付いた入力欄。 */
export const Field = ({ label, hint, error, children }: Props) => (
  <div className={styles.field}>
    <label>
      <span className={styles.label}>{label}</span>
      {children}
    </label>
    {error ? (
      <p role="alert" className={styles.error}>
        {error}
      </p>
    ) : (
      hint && <p className={styles.hint}>{hint}</p>
    )}
  </div>
);
