import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(
  fileURLToPath(new URL("./globals.css", import.meta.url)),
  "utf8",
);

describe("globals.css form-control base styling", () => {
  it("groups button, input, select, and textarea into one shared base rule", () => {
    expect(css).toMatch(/button,\s*input,\s*select,\s*textarea\s*\{/);
  });

  it("opts every form control into the theme font, not the UA default", () => {
    const rule =
      css.match(/button,\s*input,\s*select,\s*textarea\s*\{([^}]*)\}/)?.[1] ??
      "";

    expect(rule).toContain("font-family: inherit");
  });

  it("pins native select option popups to theme surface tokens", () => {
    const rule = css.match(/option\s*\{([^}]*)\}/)?.[1] ?? "";

    expect(rule).toContain("var(--bg-surface)");
    expect(rule).toContain("var(--text)");
  });
});

const chicago = readFileSync(
  fileURLToPath(new URL("./chicago.css", import.meta.url)),
  "utf8",
);

const FIELDS =
  ':where(input:not([type="checkbox"], [type="radio"]), select, textarea)';
const DROP_DOWN = "select:not([multiple], [size])";

function declarationsOf(selector: string, sheet = css): string {
  const start = sheet.indexOf(`\n${selector} {`);

  return start < 0 ? "" : sheet.slice(start, sheet.indexOf("}", start));
}

describe("globals.css field skin", () => {
  it("skins a text field, select or textarea outside any form container with the field tokens, and no checkbox or radio", () => {
    const skin = declarationsOf(FIELDS);

    expect({
      surface: skin.includes("background-color: var(--field-bg)"),
      border: skin.includes("border: 1px solid var(--border)"),
      radius: skin.includes("border-radius: var(--radius-sm)"),
      text: skin.includes("color: var(--text)"),
    }).toEqual({ surface: true, border: true, radius: true, text: true });
  });

  it("draws a drop-down's arrow in its own text colour in place of the browser's", () => {
    const arrow = declarationsOf(DROP_DOWN);

    expect({
      nativeArrowOff: arrow.includes("appearance: none"),
      drawnInTextColour: arrow.includes("currentColor"),
      roomForArrow: arrow.includes("padding-right: var(--space-7)"),
    }).toEqual({
      nativeArrowOff: true,
      drawnInTextColour: true,
      roomForArrow: true,
    });
  });

  it("keeps the arrow under the chicago theme, whose field well is a background colour and not the background shorthand", () => {
    const well = declarationsOf(
      '[data-theme-family="chicago"] .spec-card textarea',
      chicago,
    );

    expect(well).toContain("background-color: var(--field-bg)");
    expect(well).not.toMatch(/background:/);
  });

  it("draws a list box's options on the control's own surface", () => {
    expect(declarationsOf("select:is([multiple], [size]) option")).toContain(
      "background-color: transparent",
    );
  });

  it("tints checkboxes and radios with the theme accent", () => {
    expect(declarationsOf("html,\nbody")).toContain(
      "accent-color: var(--accent)",
    );
  });

  it("dims a disabled button, input, select or textarea and shows the not-allowed cursor", () => {
    const disabled = declarationsOf(
      ":where(button, input, select, textarea):disabled",
    );

    expect(disabled).toContain("opacity: 0.55");
    expect(disabled).toContain("cursor: not-allowed");
  });

  it.each([".spec-card", ".task-form"])(
    "leaves a checkbox or radio inside %s at its own size instead of stretching it like a text field",
    (container) => {
      expect(css).toContain(
        `${container} input:where(:not([type="checkbox"], [type="radio"])),`,
      );
      expect(css).not.toMatch(
        new RegExp(`\\${container} input,\\n\\${container} (select|textarea)`),
      );
    },
  );
});

describe("globals.css reset", () => {
  it("puts the margin and padding reset in a cascade layer, so a component's zero-specificity rule beats it in whatever order the sheets load", () => {
    expect(css).toMatch(
      /\n@layer reset \{\n {2}\*,\n {2}\*::before,\n {2}\*::after \{\n {4}box-sizing: border-box;\n {4}margin: 0;\n {4}padding: 0;\n {2}\}\n\}/,
    );
  });
});

describe("globals.css button skin on links", () => {
  it("paints a link marked btn or btn-secondary with the button skin, not only a button", () => {
    expect({
      primary: declarationsOf(
        ":where(button:not([class]), :is(button, a).btn, :is(button, a).btn-secondary, button.danger)",
      ),
      secondary: declarationsOf(":is(button, a).btn-secondary"),
    }).toMatchObject({
      primary: expect.stringContaining("background: var(--accent);"),
      secondary: expect.stringContaining("border: 1px solid var(--border);"),
    });
  });

  it("gives a link button the button's type and label colour, and no underline on hover", () => {
    expect({
      type: declarationsOf(":where(a.btn, a.btn-secondary)"),
      label: declarationsOf("a.btn,\na.btn:hover"),
      hover: declarationsOf("a:is(.btn, .btn-secondary):hover"),
    }).toMatchObject({
      type: expect.stringContaining("font-size: var(--fs-sm);"),
      label: expect.stringContaining("color: var(--text-on-accent);"),
      hover: expect.stringContaining("text-decoration: none;"),
    });
  });
});
