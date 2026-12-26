// One step of a walk and its proof. A step that leaves no proof, or shows a page without its styles, does not pass.
import { redact, screenshot } from "./secrets.mjs";

/** Runs in the page: its stylesheets that did not load, and how many of the classes it uses have a rule. */
function readStyles() {
  const broken = [];
  const ruled = new Set();
  const visit = (rules) => {
    for (const rule of rules) {
      for (const [, name] of (rule.selectorText ?? "").matchAll(/\.((?:\\[0-9a-f]{1,6} ?|\\.|[\w-]|[^\x00-\x7f])+)/gi)) ruled.add(name);
      if (rule.styleSheet) visit(rule.styleSheet.cssRules);
      if (rule.cssRules) visit(rule.cssRules);
    }
  };
  for (const link of document.querySelectorAll("link[rel~=stylesheet]")) if (!link.sheet?.cssRules.length) broken.push(link.href);
  for (const sheet of document.styleSheets) visit(sheet.cssRules);
  const used = new Set([...document.querySelectorAll("body, body *")].flatMap((el) => [...el.classList]));
  return { broken, used: used.size, styled: [...used].filter((name) => ruled.has(CSS.escape(name))).length };
}

export async function checkStyles(page) {
  await page.waitForLoadState("load");
  const { broken, used, styled } = await page.evaluate(readStyles);
  if (broken.length) throw new Error(`the page has no styles from ${broken.join(", ")}`);
  if (styled < used / 2) throw new Error(`the page has no styles: ${styled} of its ${used} classes have a rule`);
}

export function stepper({ page, evidence, log }) {
  // What a step was answered, for what no screen shows: then the answer is its evidence, and not a screenshot.
  let answers = [];
  const answer = (what, value) => answers.push(`${what}\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}\n`);
  const picture = async (on) => {
    if (on.url() === "about:blank") throw new Error("nothing to show: the step opened no page and gave no answer");
    await checkStyles(on);
    return screenshot(on);
  };
  /** `on` is the page the step is about, when it is the one of another person. */
  const step = async (name, fn, { on = page } = {}) => {
    answers = [];
    try {
      await fn();
      if (answers.length) evidence.step(name, true, redact(`${answers.join("\n")}\n`), "txt");
      else evidence.step(name, true, await picture(on), "png");
      log(`PASS ${name}`);
    } catch (e) {
      const why = redact(e.message.split("\n")[0]);
      const image = answers.length ? null : await screenshot(on).catch(() => null);
      if (image) evidence.step(name, false, image, "png");
      else evidence.step(name, false, redact(`${[...answers, why].join("\n")}\n`), "txt");
      log(`FAIL ${name}: ${why}`);
      throw e;
    }
  };
  return { step, answer };
}
