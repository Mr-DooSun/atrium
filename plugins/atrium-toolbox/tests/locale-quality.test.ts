// Locale quality of the toolbox string table (see tests/helpers/locale-quality.ts at the repository
// root): placeholders match English, no value is empty, nothing is left untranslated. Key parity is
// in toolbox-i18n.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { toolboxText } from "../client/toolbox/strings.ts";
import { flat, localeQualityTests, placeholders, type Nested } from "../../../tests/helpers/locale-quality.ts";

const tables: Record<string, Record<string, Nested>> = {
  toolbox: toolboxText.resources as unknown as Record<string, Nested>,
};

test("toolbox: every locale keeps English's {{placeholders}} for every key", () => {
  const en = flat(tables.toolbox.en);
  const problems: string[] = [];
  for (const [lang, table] of Object.entries(tables.toolbox)) {
    for (const [key, text] of Object.entries(flat(table))) {
      if (!(key in en)) continue;
      if (placeholders(text) !== placeholders(en[key])) problems.push(`${lang}.${key}: "${placeholders(text)}" != en "${placeholders(en[key])}"`);
    }
  }
  assert.deepEqual(problems, []);
});

localeQualityTests(tables);
