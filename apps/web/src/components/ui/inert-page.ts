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

/**
 * A finger closes a menu or a list when it lands, and the browser clicks when it lifts, on whatever is there by then.
 * Used as `onPointerDownOutside`, so the tap that closes it presses nothing else, however long it is held.
 */
export function tapOnlyCloses(event: CustomEvent<{ originalEvent: PointerEvent }>) {
  if (event.detail.originalEvent.pointerType === "mouse") return
  // What is closing is still mounted and still hears of taps outside, but the one that comes then is a new one.
  if (!document.querySelector(':is([role="menu"], [role="listbox"])[data-state="open"]')) return
  const tap = new AbortController()
  const end = () => tap.abort()
  const options = { capture: true, signal: tap.signal }
  window.addEventListener("touchend", (lift) => {
    if (lift.cancelable) lift.preventDefault()
    end()
  }, { ...options, passive: false })
  window.addEventListener("touchcancel", end, options)
  window.addEventListener("pointerdown", end, options)
}
