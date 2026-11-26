import { segmentStatements } from "@re-cinq/lore-shared/spec-segment.js";
import { statementLabelOf } from "@re-cinq/lore-shared/utopia/names.js";

/** The statements whose FR label an earlier statement of the same document opens with, each with the line of the first one. */
function repeatedLabels(markdown) {
  const first = new Map();
  const repeated = [];

  for (const statement of segmentStatements(markdown)) {
    const label = statementLabelOf(statement.text);

    if (label === undefined) {
      continue;
    }

    if (first.has(label)) {
      repeated.push({ statement, firstLine: first.get(label) });
      continue;
    }
    first.set(label, statement.line ?? 1);
  }

  return repeated;
}

/** Reports a statement that opens with an FR label another statement of the same spec opened with before it. The Utopia mirror names a statement by its label (specs/utopia-graph-mirror, Names), so two statements with one label are told apart only by their order, and removing the first hands its name, and its tests, to the second. */
const rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report an FR label that opens more than one statement of one spec.",
    },
    schema: [],
    messages: {
      repeated:
        "{{label}} already labels the statement on line {{first}}: give this statement a label of its own, since the mirror tells two statements with one label apart only by their order.",
    },
  },
  create(context) {
    return {
      "root:exit"() {
        for (const { statement, firstLine } of repeatedLabels(
          context.sourceCode.text,
        )) {
          context.report({
            loc: { line: statement.line ?? 1, column: 1 },
            messageId: "repeated",
            data: {
              label: statementLabelOf(statement.text).toUpperCase(),
              first: String(firstLine),
            },
          });
        }
      },
    };
  },
};

export default rule;
