// Passive info alert; role="status" not "alert" — ambient context, never a failed action (see FormError). The warning variant is the exception: something failed and the person should know, so it is an alert region led by an icon.
import type { ReactNode } from "react";
import Icon from "@/components/Icon";
import styles from "./Alert.module.scss";

type AlertVariant = "info" | "secondary" | "warning";

interface AlertProps {
  variant?: AlertVariant;
  children: ReactNode;
  action?: ReactNode;
}

export function Alert({ variant = "info", children, action }: AlertProps) {
  const region = alertRegion(variant);
  const message = (
    <AlertMessage isWarning={variant === "warning"}>{children}</AlertMessage>
  );

  return action ? (
    <AlertWithAction {...region} action={action}>
      {message}
    </AlertWithAction>
  ) : (
    <p {...region}>{message}</p>
  );
}

function alertRegion(variant: AlertVariant) {
  return {
    role: variant === "warning" ? "alert" : "status",
    className: `${styles.alert} ${styles[variant]}`,
  };
}

function AlertMessage({
  isWarning,
  children,
}: {
  isWarning: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {isWarning && <Icon name="warning" size={16} />}
      {children}
    </>
  );
}

function AlertWithAction({
  role,
  className,
  action,
  children,
}: {
  role: string;
  className: string;
  action: ReactNode;
  children: ReactNode;
}) {
  return (
    <div role={role} className={`${className} ${styles.withAction}`}>
      <span className={styles.message}>{children}</span>
      <span className={styles.action}>{action}</span>
    </div>
  );
}
