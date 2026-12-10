"use client";

import { copyText } from "@/lib/copy-text";
import ContextMenu from "./ContextMenu";
import CopyButton from "./CopyButton";
import Markdown from "./Markdown";
import styles from "./CopyableMarkdown.module.scss";

/** Markdown prose beside a Copy button, with a right-click "Copy as Markdown". */
export default function CopyableMarkdown({ markdown }: { markdown: string }) {
  return (
    <ContextMenu
      items={[
        { label: "Copy as Markdown", onSelect: () => void copyText(markdown) },
      ]}
    >
      <div className={styles.block}>
        <Markdown markdown={markdown} className={styles.body} />
        <CopyButton text={markdown} />
      </div>
    </ContextMenu>
  );
}
