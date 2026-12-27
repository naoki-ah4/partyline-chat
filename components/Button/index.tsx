import type { ComponentProps } from "react";
import styles from "./index.module.css";

type Props = ComponentProps<"button"> & { variant?: "plain" | "primary" | "danger" };

export const Button = ({ variant = "plain", type = "button", className, ...props }: Props) => (
  <button type={type} className={[styles.button, styles[variant], className].filter(Boolean).join(" ")} {...props} />
);
