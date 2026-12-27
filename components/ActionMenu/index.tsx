import { Menu } from "@base-ui/react/menu";
import { IconDots } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { IconButton } from "../IconButton";
import styles from "./index.module.css";

export type Action = { label: string; icon: ReactNode; danger?: boolean; onSelect: () => void };

/** 「…」から開く、1行分の操作の一覧。 */
export const ActionMenu = ({ label, actions }: { label: string; actions: Action[] }) => (
  <Menu.Root>
    <Menu.Trigger
      render={
        <IconButton label={label}>
          <IconDots size={20} />
        </IconButton>
      }
    />
    <Menu.Portal>
      <Menu.Positioner align="end" sideOffset={4} className={styles.positioner}>
        <Menu.Popup className={styles.menu}>
          {actions.map(({ label, icon, danger, onSelect }) => (
            <Menu.Item key={label} onClick={onSelect} className={danger ? `${styles.item} ${styles.danger}` : styles.item}>
              {icon}
              <span>{label}</span>
            </Menu.Item>
          ))}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
);
