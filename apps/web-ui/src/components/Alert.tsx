// Passive info alert; role="status" not "alert" — ambient context, never a failed action (see FormError). The warning variant is the exception: something failed and the person should know, so it is an alert region led by an icon.
import type { ReactNode } from "react";
import Icon from "@/components/Icon";
import styles from "./Alert.module.scss";

export function Alert({
  variant = "info",
  children,
  action,
}: {
  variant?: "info" | "secondary" | "warning";
  children: ReactNode;
  action?: ReactNode;
}) {
  const isWarning = variant === "warning";

  const role = isWarning ? "alert" : "status";
  const className = `${styles.alert} ${styles[variant]}`;
  const message = (
    <>
      {isWarning && <Icon name="warning" size={16} />}
      {children}
    </>
  );

  if (action) {
    return (
      <div role={role} className={`${className} ${styles.withAction}`}>
        <span className={styles.message}>{message}</span>
        <span className={styles.action}>{action}</span>
      </div>
    );
  }

  return (
    <p role={role} className={className}>
      {message}
    </p>
  );
}
