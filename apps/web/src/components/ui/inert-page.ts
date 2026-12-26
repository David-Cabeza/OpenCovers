/** The largest parts of `node` that hold no live region: Radix leaves those readable too, and a message may come in one. */
function withoutLiveRegions(node: Element): Element[] {
  if (node.matches("[aria-live]")) return []
  return node.querySelector("[aria-live]") ? [...node.children].flatMap(withoutLiveRegions) : [node]
}

// A modal menu or list marks the page and the dialogs behind it aria-hidden but leaves their controls focusable, which
// axe flags (aria-hidden-focus). Used as the ref of the open content, this makes them inert until it starts to close:
// its closing animation keeps it mounted for a moment more, and a click in that time has to land.
export function inertPage(content: HTMLElement | null): (() => void) | void {
  // A closed Select keeps its content mounted outside the document.
  if (!content?.isConnected) return
  let held: Element[] = []
  const release = () => {
    for (const node of held) node.removeAttribute("inert")
    held = []
  }
  const sync = () => {
    release()
    if (content.dataset.state === "closed") return
    held = [...document.querySelectorAll('#root, [data-slot="dialog-content"]')]
      .flatMap(withoutLiveRegions)
      .filter((node) => !node.hasAttribute("inert"))
    for (const node of held) node.setAttribute("inert", "")
  }
  sync()
  const observer = new MutationObserver(sync)
  observer.observe(content, { attributeFilter: ["data-state"] })
  return () => {
    observer.disconnect()
    release()
  }
}
