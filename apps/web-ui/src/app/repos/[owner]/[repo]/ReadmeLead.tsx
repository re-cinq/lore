import GitHubMarkdown from "@/components/GitHubMarkdown";
import type { RepoReadme } from "@/lib/github";
import { leadParagraph, resolveUrl } from "./readme-markdown";
import styles from "./RepoHeader.module.css";

/** The README's first paragraph of text, rendered, its links resolved against the repository; nothing when the README has none. */
export default function ReadmeLead({
  markdown,
  rawBaseUrl,
  htmlUrl,
}: RepoReadme) {
  const paragraph = leadParagraph(markdown);

  if (!paragraph) {
    return null;
  }

  return (
    <div className={styles.lead}>
      <GitHubMarkdown
        markdown={paragraph}
        urlTransform={(url, key) =>
          resolveUrl(url, key === "src" ? rawBaseUrl : htmlUrl)
        }
      />
    </div>
  );
}
