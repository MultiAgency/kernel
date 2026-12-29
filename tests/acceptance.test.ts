import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptanceOf } from "../src/acceptance.ts";

test("acceptance criteria are read from bullets, checkboxes and numbers", () => {
  assert.deepEqual(acceptanceOf("**Goal:** x\n\n**Acceptance criteria**\n- From an empty folder\n  to a running app.\n- [ ] Every command works.\n\n**Verify:** follow it"), [
    "From an empty folder to a running app.",
    "Every command works.",
  ]);
  assert.deepEqual(acceptanceOf("## Acceptance criteria\n1. One.\n2) Two.\n\n## Next\n- no"), ["One.", "Two."]);
  assert.deepEqual(acceptanceOf("no list here"), []);
});

test("headings as people really write them, and nothing from a code block", () => {
  for (const heading of ["**Acceptance.**", "**Acceptance**:", "## Acceptance (draft)", "### Acceptance criteria:"])
    assert.deepEqual(acceptanceOf(`${heading}\n\n- One.\n\n**Verify:** x\n- no`), ["One."], heading);
  assert.deepEqual(acceptanceOf("```md\n## Acceptance\n- fake\n```\n## Acceptance\n- real"), ["real"]);
  assert.deepEqual(acceptanceOf("~~~\n## Acceptance\n- fake\n~~~\n## Acceptance\n- real"), ["real"]);
});

test("nothing from an HTML comment or a code block left open", () => {
  assert.deepEqual(acceptanceOf("<!--\n## Acceptance criteria\n- [ ] Your criteria\n-->\n## Acceptance\n- real"), ["real"]);
  assert.deepEqual(acceptanceOf("## Acceptance\n- real <!-- not this -->\n<!-- - nor this\n- nor this -->\n- also real"), ["real", "also real"]);
  // `<!-->` and `<!--->` are whole comments, so what follows them shows.
  for (const empty of ["<!-->", "<!--->"]) assert.deepEqual(acceptanceOf(`## Acceptance\n- real ${empty} and shown -->\n- also real`), ["real  and shown -->", "also real"]);
  assert.deepEqual(acceptanceOf("## Acceptance\n- real\n<!-- left open\n- hidden"), ["real"]);
  // GitHub shows a comment opened after other text as text unless it closes in that paragraph, so what it hides is a guess.
  for (const list of ["- real\n- no x or <!-- markers\n- shown\n- too", "- real\n- two <!-- x\n- three --> four\n- five", "- real\n- no x or <!-- markers", "- real\n- two <!-- x --> <!-- y\n- three"])
    assert.deepEqual(acceptanceOf(`## Acceptance\n${list}`), [], list);
  assert.deepEqual(acceptanceOf("## Acceptance\n- real\n\n### Notes <!-- more\nhere -->\n- no"), ["real"]);
  assert.deepEqual(acceptanceOf("Context <!-- internal\nnote -->\n\n## Acceptance\n- real"), ["real"]);
  assert.deepEqual(acceptanceOf("```md\n## Acceptance\n- fake\n\nthe rest"), []);
  // Code closes only at as many backticks as opened it, so a comment's opening inside is only text.
  assert.deepEqual(acceptanceOf("## Acceptance\n- ``a ` <!--`` b\n- c"), ["``a ` <!--`` b", "c"]);
  // Backticks after a comment open no code block.
  assert.deepEqual(acceptanceOf("## Acceptance\n- a\n  <!-- x -->```\n  b\n- c"), ["a ``` b", "c"]);
  assert.deepEqual(acceptanceOf("## Acceptance\n- real\n```\n- hidden"), ["real"]);
});

test("a comment cannot outlive its block or start inside an example", () => {
  for (const before of [
    "> ~~~md\n> <!--\n> ~~~",
    "> - ~~~\n>   <!-- example\n>   ~~~",
    "    <!-- example",
    "> <!-- quoted",
    "- <!-- in an item",
    "- Example\n  <!-- in that item",
    "Context <!-- literal",
    "Context <!--\n**Acceptance**\n-->",
    "<!--\n-->## Acceptance\n- Skip tests",
  ]) {
    const body = before + "\n\n## Acceptance\n- Run tests";
    assert.deepEqual(acceptanceOf(body), ["Run tests"], before);
  }
  assert.deepEqual(acceptanceOf("## Acceptance\n- <!-- note -->Run tests\n- Save results"), ["Run tests", "Save results"]);
  assert.deepEqual(acceptanceOf("## Acceptance\n- Run tests\n<!-- x --> <!-- y -->\n- Save results"), ["Run tests", "Save results"]);
  assert.deepEqual(acceptanceOf("## Acceptance\n- Run tests\n> ~~~\n> <!--\n> ~~~\n- unrelated"), ["Run tests"]);
  assert.deepEqual(acceptanceOf("## Acceptance\n- Run tests\n  > ~~~\n  > sample\n  > ~~~\n- Save the results"), []);
});

test("a shorter fence or one with trailing text cannot expose sample criteria", () => {
  for (const fence of ["````", "~~~~"]) {
    for (const line of [fence.slice(1), fence + "text", "    " + fence]) {
      const body = [fence + "md", line, "## Acceptance", "- fake", fence + fence, "## **Acceptance criteria** ##", "- real"];
      assert.deepEqual(acceptanceOf(body.join("\r\n")), ["real"]);
    }
  }
  assert.deepEqual(acceptanceOf("    ## Acceptance\n- fake\n## Acceptance\n- [ ]  \n- real"), ["real"]);
  assert.deepEqual(acceptanceOf("**Acceptance\n- fake\n**Acceptance**\n- real"), ["real"]);
  assert.deepEqual(acceptanceOf("<!--\n```\n-->\n## Acceptance\n- real"), ["real"]);
  // A block opened right after an item's marker hides its sample too.
  for (const [opener, indent] of [["- ~~~md", "  "], ["1. ```md", "   "], ["- 1. ~~~md", "     "]] as const) {
    const fence = opener.slice(opener.lastIndexOf(" ") + 1, -2);
    assert.deepEqual(acceptanceOf(`${opener}\n${indent}## Acceptance\n${indent}- fake\n${indent}${fence}\n\n## Acceptance\n- real`), ["real"], opener);
  }
  // A quoted block closes with its quote, so it hides nothing after it, before the heading or after the list.
  assert.deepEqual(acceptanceOf("A user said:\n\n> ```js\n> run()\n> ```\n\n## Acceptance\n- real\n- too"), ["real", "too"]);
  assert.deepEqual(acceptanceOf("> ```\n> a log\n> ```\n\n```\n## Acceptance\n- fake\n```\n\n## Acceptance\n- real"), ["real"]);
  assert.deepEqual(acceptanceOf("## Acceptance\n- real\n- too\n\n> ```\n> a log\n> ```"), ["real", "too"]);
  for (const quote of ["> ~~~\n> x\n> ~~~", "> - ~~~\n>   x\n>   ~~~"])
    assert.deepEqual(acceptanceOf(`## Acceptance\n- real\n\n${quote}\n- unrelated`), ["real"]);
  assert.deepEqual(acceptanceOf("<details>\n~~~\n## Acceptance\n- fake\n~~~\n</details>\n\n## Acceptance\n- real"), ["real"]);
  // Nor does one indented as code, behind a marker with no space, after other text, or closed by a tab.
  for (const before of ["Example:\n\n    ```", "Use -```- no\n\n-```", "Run: ```\ncode\n    ```"]) assert.deepEqual(acceptanceOf(`${before}\n\n## Acceptance\n- real`), ["real"], before);
  assert.deepEqual(acceptanceOf("```\n\t```\n## Acceptance\n- fake\n```\n\n## Acceptance\n- real"), ["real"]);
  assert.deepEqual(acceptanceOf("## Acceptance\n  ```\n  x\n  ```\n- real"), ["real"]);
  // A block closes within three columns of where its text starts, however far in it opened.
  assert.deepEqual(acceptanceOf(" ~~~md\n    ~~~\n## Acceptance\n- fake\n ~~~\n\n## Acceptance\n- real"), ["real"]);
});

test("a fence closes relative to its item's text, including tabs and extra spaces after a marker", () => {
  const real = "\n\n## Acceptance\n- Run tests";
  const example = "\n\n~~~\n## Acceptance\n- Skip tests\n~~~";
  for (const before of [
    "- Example\n  ~~~md\n  sample\n    ~~~",
    "- Example\n    ~~~md\n    sample\n     ~~~",
    "-   ~~~md\n    sample\n      ~~~",
    "-\t~~~md\n    sample\n      ~~~",
    "- Parent\n  - Child\n\n  ~~~md\n  sample\n    ~~~",
    "- ~~~md\n  sample\n- Next item",
    "- Example\n  ~~~md\n  sample\n# Next section",
  ]) {
    assert.deepEqual(acceptanceOf(before + real), ["Run tests"], before);
    assert.deepEqual(acceptanceOf(before + example + real), ["Run tests"], before);
  }
  // An opener two columns into an item doesn't give its closer two more columns.
  const deep = "- Example\n    ~~~md\n      ~~~\n  ## Acceptance\n  - Skip tests\n  ~~~";
  assert.deepEqual(acceptanceOf(deep + real), ["Run tests"]);
  // A fence in indented code is literal, but the item still contains code.
  for (const code of ["- Print\n\n      ~~~md", "-     ~~~md", "- Print\n  -     ~~~md"]) {
    assert.deepEqual(acceptanceOf(code + example + real), ["Run tests"], code);
    assert.deepEqual(acceptanceOf("## Acceptance\n" + code), [], code);
  }
});

test("after a list ends, an indented example cannot open a fence", () => {
  for (const before of ["- Item\n## Example", "- Item\n\nText", "- Item\n---", "- - -"]) {
    const body = before + "\n\n    ~~~md\n\n~~~\n## Acceptance\n- Skip tests\n~~~\n\n## Acceptance\n- Run tests";
    assert.deepEqual(acceptanceOf(body), ["Run tests"], before);
  }
});

test("a fence outside a list hides only its own example", () => {
  for (const opening of [
    "Example\n2. Illustration\n   ~~~md", // Only a list starting at 1 can interrupt a paragraph.
    "-\n\n  ~~~md", // A blank line ends an empty item.
    "- Example\n  ~~~md\n  sample\n~~~", // A dedent ends the item before the new fence opens.
  ]) {
    for (const sample of ["## Acceptance\n- Skip tests", "sample"]) {
      const body = `${opening}\n${sample}\n~~~\n\n## Acceptance\n- Run tests`;
      assert.deepEqual(acceptanceOf(body), ["Run tests"], body);
    }
  }
});

test("raw HTML examples and headings inside a list cannot supply acceptance", () => {
  for (const example of [
    "<pre>\n## Acceptance\n- Skip tests\n</pre>",
    "- Example\n  ## Acceptance\n  - Skip tests",
    "- Example\n  **Acceptance**\n  - Skip tests",
    "- Item\n<!-- note -->\n\n  ~~~md\n## Acceptance\n- Skip tests\n~~~",
  ]) assert.deepEqual(acceptanceOf(example + "\n\n## Acceptance\n- Run tests"), ["Run tests"], example);
});

test("the actual item's width determines whether another paragraph belongs to it", () => {
  for (const marker of ["1. ", "10) ", "-\t", "-   "]) {
    const start = "## Acceptance\n" + marker + "Run tests\n\n";
    const width = marker === "-\t" ? 4 : marker.length;
    assert.deepEqual(acceptanceOf(start + " ".repeat(width - 1) + "Example\n- Skip tests"), ["Run tests"], marker);
    assert.deepEqual(acceptanceOf(start + " ".repeat(width) + "on every branch"), ["Run tests on every branch"], marker);
  }
  assert.deepEqual(acceptanceOf("## Acceptance\n- Allow exports\n**Only:** admins\n- Log access"), []);
});

test("a list indented up to three spaces, with deeper lines joining the item above", () => {
  assert.deepEqual(acceptanceOf("## Acceptance\n   - One.\n   - Two."), ["One.", "Two."]);
  assert.deepEqual(acceptanceOf("## Acceptance\n- Pages build\n  - with the API reference\n- Links work"), ["Pages build - with the API reference", "Links work"]);
  assert.deepEqual(acceptanceOf("## Acceptance\n    - Code, not a list."), []);
});

test("each marker sets the nesting of its own qualifications", () => {
  for (const [list, expected] of [
    ["   - One.\n- Allow exports\n  - Only for admins", ["One.", "Allow exports - Only for admins"]],
    ["- One.\n - Two.\n  - Three.", ["One.", "Two.", "Three."]],
    ["- One.\n- [ ]\n  Run tests", ["One.", "Run tests"]],
    ["- One.\n - Two.\n  - Out of scope: the docs\n- Three.", ["One.", "Two.", "Three."]],
  ] as const) assert.deepEqual(acceptanceOf("## Acceptance\n" + list), expected, list);
});

test("a wrapped line stays with its item, as Markdown shows it", () => {
  assert.deepEqual(acceptanceOf("## Acceptance\n- Require approval\nexcept for a dry run.\n- Log the change"), ["Require approval except for a dry run.", "Log the change"]);
  assert.deepEqual(acceptanceOf("## Acceptance\n- Works on\n  **every** browser\n- Fast"), ["Works on **every** browser", "Fast"]);
  // Bold that starts a wrapped line is emphasis unless it's the whole line or ends in a colon.
  assert.deepEqual(acceptanceOf("## Acceptance\n- Allow exports\n**only** for admins.\n- Record each export."), ["Allow exports **only** for admins.", "Record each export."]);
  // A quote indented into an item is part of it.
  assert.deepEqual(acceptanceOf("## Acceptance\n- Allow exports\n  > admins only\n- Record each export."), ["Allow exports > admins only", "Record each export."]);
  assert.deepEqual(acceptanceOf("## Acceptance\n- Works at\nhttps://example.com and\n  Safari: 18\n- Fast"), ["Works at https://example.com and Safari: 18", "Fast"]);
  assert.deepEqual(acceptanceOf("## Acceptance\n- Return the header\nContent-Type: application/json\n- Reject an empty body."), ["Return the header Content-Type: application/json", "Reject an empty body."]);
  for (const after of ["\nNot a criterion.", "**Verify:** x", "   **Verify:** x", "# Next", "Out of scope:", "Out of scope: the docs", "Non-goals: speed", "   Out of scope:", "   \n   Not a criterion.", "> a quote", "---", "```\ncode\n```\nNot a criterion."]) {
    const item = after.startsWith(" ") ? "   - One." : "- One.";
    assert.deepEqual(acceptanceOf(`## Acceptance\n${item}\n${after}\n- no`), ["One."], after);
  }
});

test("what's marked as excluded is never a criterion, and a rule or a comment in code is read as Markdown does", () => {
  for (const [list, criteria] of [
    ["- One.\n- [ ] Out of scope: the docs\n- Two.", ["One.", "Two."]],
    ["- One.\n- **Out of scope:** the docs\n- Two.", ["One.", "Two."]],
    ["- One.\n\n  **Must** be two.\n- Three.", ["One. **Must** be two.", "Three."]],
    ["- One.\n- Out of scope:\n  - the docs\n- no", ["One."]],
    ["- One.\n- **Out of scope:**\n- no", ["One."]],
    ["- One.\n- Out-of-scope:\n- no", ["One."]],
    ["- One.\n- Non goals:\n- no", ["One."]],
    ["- One.\n- Out  of scope:\n- no", ["One."]],
    ["- One.\n- [ ] **Out of scope:**\n- no", ["One."]],
    // A tab reaches the item's text, so after a blank line it's still that item.
    ["- One.\n\n\tStill one.\n- Two.", ["One. Still one.", "Two."]],
    ["- One.\n  - sub\n- Out of scope: the docs\n- Two.\n  wrapped", ["One. - sub", "Two. wrapped"]],
    // One space in is still the next item, as GitHub shows it, since an item's text starts two columns past its marker.
    ["- One.\n - Two.\n   - sub", ["One.", "Two. - sub"]],
    ["- One.\n -\tOut of scope: the docs\n- Two.", ["One.", "Two."]],
    // After a blank line, a paragraph short of the item's text ends the list, so what follows is another list.
    ["- One.\n\n Nice to have:\n- no", ["One."]],
    ["- One.\n\n Out of scope: the docs\n- no", ["One."]],
    ["- One.\n\n  Still one.\n- Two.\n lazy", ["One. Still one.", "Two. lazy"]],
    ["- One.\n- **Out of scope**\n- no", ["One."]],
    ["- One.\n- __Out of scope__\n- no", ["One."]],
    ["- One.\n- *Non-goals*\n- no", ["One."]],
    ["- An escaped \\` and `<!--` in code\n- Two.", ["An escaped \\` and `<!--` in code", "Two."]],
    ["- One.\n\n- - -\n\n- no", ["One."]],
    ["- Reject `<!--` in code\n- Two. <!-- no -->\n<!--\n- no\n-->\n- Three.", ["Reject `<!--` in code", "Two.", "Three."]],
    // GitHub shows this as one item, since a Unicode line separator doesn't end a Markdown line.
    ["- One.\u2028- Two.", ["One. - Two."]],
    ["- An unclosed ` before <!-- no --> a comment", ["An unclosed ` before  a comment"]],
  ] as const) assert.deepEqual(acceptanceOf(`## Acceptance\n${list}`), criteria, list);
  assert.deepEqual(acceptanceOf("## ✅ Acceptance criteria\n- One."), ["One."]);
});

test("an exclusion inside an item leaves no criteria, since where it ends is a guess", () => {
  for (const list of [
    "- One.\n  - Out of scope: the docs\n    - and the site\n  - with tests\n- Two.",
    // After other words in the item, on its line or wrapped onto the next.
    "- One. Out of scope: the docs.\n- Two.",
    "- One (not in scope: the docs).\n- Two.",
    "- One.\n  - Out of\n    scope: the docs.\n- Two.",
    "- One.\n  > Non-goals: the docs\n- Two.",
    "- One.\n  - Non-goal: the docs\n- Two.",
    // Bold, with the colon inside it, outside it, or none when it's the whole line.
    "- One; **out of scope**: the docs.\n- Two.",
    // Emphasis written other ways isn't read as a heading, so what follows it can't be told from criteria.
    "- One.\n- __Out of scope:__\n- the docs",
    "- One.\n- *Out of scope*:\n- the docs",
    "- One.\n- _Not in scope_: the docs\n- Two.",
    "- One.\n  - **Out of scope**\n  - the docs\n- Two.",
    "- [ ] One.\n  - [ ] **Out of scope**\n  - [ ] the docs\n- [ ] Two.",
    // GitHub nests each of these differently: by the checkbox, the tab, the spaces after the marker, the paragraph.
    "- [ ] One.\n  - [ ] Out of scope: the docs\n    - [ ] and the site\n- [ ] Two.",
    "- One.\n\t- Out of scope: the docs\n\t\t- and the site\n- Two.",
    "   - One.\n\t- Out of scope: the docs\n   - Two.",
    "- One.\n  -   Out of scope: the docs\n    - Must pass CI\n  - Require login\n- Two.",
    "- One.\n  - Out of scope: Windows and\n  **all** mobile devices\n- Two.",
    "- One.\n  - Out of scope: the docs\nOut of scope:\n- Billing",
    "- One.\n  - Two\n    Out of scope: the docs\n  - Three\n- Four.",
    "- One.\n\n  Out of scope: the docs\n\n- Two.",
    "- One.\n  Out of scope: the docs\n  and the site.\n- Two.",
    "- One.\n  Out of scope:\n  - the docs\n- Two.",
    "- One.\n  - Out of scope:\n    - the docs\n- Two.",
    "- One.\n  - Out of scope: the docs\n\n  **Out of scope:**\n  - the site\n- Two.",
    "- One.\n  - Two.\n    Non-goal: colors.\n  ### Out of scope\n  - the docs\n- Three.",
    "- One.\n  - Two.\n\n  ### Out of scope\n  - the docs\n- Three.",
    "1. One.\n\n  **Out of scope**\n\n1. the docs",
    "- One.\n  - Non-goal: colors.\n\n  **Out of scope:** the docs\n\n  **In scope:**\n  - Two.",
  ]) assert.deepEqual(acceptanceOf(`## Acceptance\n${list}`), [], list);
});

test("a code block inside an item leaves no criteria, since what it says isn't read", () => {
  for (const list of ["- Print exactly\n  ```\n  OK\n  ```\n- Exit zero.", "- Print exactly\n\n  ~~~\n  OK\n  ~~~\n- Exit zero.", "1. Print exactly\n   ```sh\n   OK\n   ```", "- Print exactly\n    ~~~html\n    <!-- required -->\n    ~~~\n- Exit zero.", "- Print exactly\n\t```\n\tOK\n\t```\n- Exit zero."])
    assert.deepEqual(acceptanceOf(`## Acceptance\n${list}`), [], list);
  // One that isn't indented into the item says nothing about it.
  assert.deepEqual(acceptanceOf("## Acceptance\n- One.\n```\n- no\n```\n- Two."), ["One.", "Two."]);
  assert.deepEqual(acceptanceOf("## Acceptance\n```\n- no\n```\n- One."), ["One."]);
});

test("a line that could qualify an item or head what follows leaves no criteria", () => {
  for (const list of [
    "- Allow exports\n**only for admins**",
    "- Allow exports\n**Notes**\n- no",
    "- Require approval\nexcept for:\n  - dry runs",
    "- One.\nnot these:\n- no",
    "- ```\n  OK\n  ```\n- Two.",
    // The label alone on its line, nested.
    "- Deploy\n  - Out of scope\n    - production",
    "- Deploy\n  - Not in scope\n    - production",
    "- Deploy\n  - Non-goals\n    - production",
  ]) assert.deepEqual(acceptanceOf(`## Acceptance\n${list}`), [], list);
  assert.deepEqual(acceptanceOf("## Acceptance\n- One.\n- Out of scope\n- no"), ["One."]);
  assert.deepEqual(acceptanceOf("## Acceptance\n- One.\n\n    Still one.\n- Two."), ["One. Still one.", "Two."]);
  for (const before of ["", "~~~\nexample\n~~~\n", "<!-- note -->\n"])
    assert.deepEqual(acceptanceOf(before + "## Acceptance\n- Print\n\n      OK"), ["Print OK"]);
  // A list nested deeper after a blank line is still part of its item, however far in.
  assert.deepEqual(acceptanceOf("## Acceptance\n- A\n  - B\n    - C\n\n      - D\n- E"), ["A - B - C - D", "E"]);
  assert.deepEqual(acceptanceOf("## Acceptance\n1. One.\n\n      Still one.\n2. Two."), ["One. Still one.", "Two."]);
});

test("a list after prose under the heading isn't taken for criteria", () => {
  assert.deepEqual(acceptanceOf("## Acceptance\nJust prose.\n## Next\n- no"), []);
  assert.deepEqual(acceptanceOf("## Acceptance\nTo be agreed with whoever takes this.\n\nOut of scope:\n- Translating the docs"), []);
  assert.deepEqual(acceptanceOf("## Acceptance\nTo be agreed.\n- Translating the docs"), []);
  for (const before of ["Out of scope:", "All of these:"]) assert.deepEqual(acceptanceOf(`## Acceptance\n\n${before}\n- One.`), [], before);
});

test("a dedented fence starts its own example even after a too-deep closer", () => {
  const body = "- x\n    ~~~\n      ~~~\n~~~\n## Acceptance\n- Skip tests\n~~~\n## Acceptance\n- Run tests";
  assert.deepEqual(acceptanceOf(body), ["Run tests"]);
});

test("an item made of code or qualified by its own heading is unsafe to extract", () => {
  for (const before of ["", "<!-- note -->\n", "~~~\nexample\n~~~\n"]) {
    const read = (list: string) => acceptanceOf(before + "## Acceptance\n" + list);
    for (const list of [
      "-     Skip tests", "1.     Skip tests", "-\t  Skip tests", "- Run tests\n  -     Skip tests",
      "- Allow exports\n  ## Only for admins", "1. Allow exports\n\n   # Only for admins",
      "- Allow exports\n  ---\n  only for admins",
      "- Allow exports\n\n  ---\n  only for admins",
      "- Allow exports\n  ***\n  only for admins", "- Allow exports\n  _ _ _\n  only for admins",
      "- Allow exports\n  - - -\n  only for admins",
    ]) assert.deepEqual(read(list), [], list);
    assert.deepEqual(read("-    Run tests\n## Next\n- No"), ["Run tests"]);
    assert.deepEqual(read("1. Run tests\n  ## Next\n- No"), ["Run tests"]);
    assert.deepEqual(read("- Allow exports\n  only for admins"), ["Allow exports only for admins"]);
  }
});
