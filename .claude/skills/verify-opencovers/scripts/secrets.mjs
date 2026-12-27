// What no evidence may hold: whoever has one of these gets in. An API key, a mail key, an invitation, in its link or
// alone, and the private link of a guest. They are known by their shape, so a step that fails before it knows the value
// hides it too. What is not the secret stays, to tell what was there.
const SHAPES = [
  [/\b(oc|re)_[\w-]{6,}/g, "$1_…"],
  [/\b([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.[\w-]{8,}/gi, "$1.…"],
  [/(\/r(?:\/waitlist)?(?:\?[^\s"'#]*)?#)[^\s"'<>\\]+/g, "$1…"],
  [/("\w*token"\s*:\s*")[^"]+/gi, "$1…"],
];

export const redact = (text) => SHAPES.reduce((clean, [shape, rest]) => clean.replace(shape, rest), text);

/** Runs in the page. Gives the function that puts back what it covered, so the walk reads the page as it is. */
function cover(shapes) {
  const clean = (text) => shapes.reduce((left, [source, flags, rest]) => left.replace(new RegExp(source, flags), rest), text);
  const covered = [];
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const node = texts.currentNode;
    const { data } = node;
    if (clean(data) === data) continue;
    node.data = clean(data);
    covered.push(() => { node.data = data; });
  }
  for (const field of document.querySelectorAll("input, textarea")) {
    if (clean(field.value) === field.value) continue;
    // Not its value: React writes that again when it draws.
    field.style.webkitTextSecurity = "disc";
    covered.push(() => { field.style.webkitTextSecurity = ""; });
  }
  return () => covered.forEach((putBack) => putBack());
}

/** A screenshot with every secret covered. With no way to cover them there is no screenshot. */
export async function screenshot(page) {
  const covered = await page.evaluateHandle(cover, SHAPES.map(([shape, rest]) => [shape.source, shape.flags, rest]));
  try {
    return await page.screenshot();
  } finally {
    await covered.evaluate((putBack) => putBack()).catch(() => {});
  }
}
