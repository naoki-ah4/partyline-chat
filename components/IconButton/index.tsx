import { Tooltip } from "@base-ui/react/tooltip";
import type { ComponentProps } from "react";
import styles from "./index.module.css";

type Props = Omit<ComponentProps<"button">, "aria-label"> & {
  /** 読み上げる名前。マウスを載せたときにも出す。 */
  label: string;
  variant?: "ghost" | "primary";
};

/** アイコンだけのボタン。何のボタンか分かるように、名前を必ず付ける。 */
export const IconButton = ({ label, variant = "ghost", type = "button", disabled, className, children, ...props }: Props) => (
  <Tooltip.Root>
    <Tooltip.Trigger
      {...props}
      // Trigger の disabled は、ツールチップを出さないという意味になる。ボタン自体に付ける。
      render={<button type={type} disabled={disabled} />}
      aria-label={label}
      className={[styles.button, styles[variant], className].filter(Boolean).join(" ")}
    >
      {children}
    </Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Positioner sideOffset={6} className={styles.positioner}>
        <Tooltip.Popup className={styles.tooltip}>{label}</Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  </Tooltip.Root>
);
