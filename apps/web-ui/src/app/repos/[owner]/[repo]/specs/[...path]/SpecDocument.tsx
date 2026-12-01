import SpecDetails, { type StatementInfo } from "../SpecDetails";
import { splitMarkdownSections } from "@/lib/markdown-sections";
import styles from "./SpecDocument.module.css";

interface SpecDocumentProps {
  repo: string;
  branch?: string;
  content: string;
  statements: StatementInfo[];
}

export default function SpecDocument(props: SpecDocumentProps) {
  const sections = splitMarkdownSections(props.content);

  return (
    <>
      {sections.map((section, index) => (
        <section key={index} data-doc-section className={styles.section}>
          <SpecDetails
            repo={props.repo}
            branch={props.branch}
            content={section.body}
            statements={props.statements}
          />
        </section>
      ))}
    </>
  );
}
