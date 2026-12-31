/** Longer than a tap takes from the finger to the click, and less than anybody takes to see that a button has moved. */
const SETTLE_MS = 500
const CONTROLS = "button, input, textarea, select, a[href], label"

type Point = { clientX: number; clientY: number }
export type Press = Point & { timeStamp: number }

const holds = (box: DOMRect, { clientX: x, clientY: y }: Point) => x >= box.left && x < box.right && y >= box.top && y < box.bottom

/** Where a dialog and its buttons and fields are. */
const layoutOf = (dialog: Element) => ({
  box: dialog.getBoundingClientRect(),
  controls: [...dialog.querySelectorAll(CONTROLS)].map((control) => ({ control, box: control.getBoundingClientRect() })),
})
type Layout = ReturnType<typeof layoutOf>

/** The button or field of a dialog at a point, null if there is none, undefined outside the dialog. */
const controlAt = ({ box, controls }: Layout, point: Point) =>
  holds(box, point) ? (controls.filter((each) => holds(each.box, point)).at(-1)?.control ?? null) : undefined

let moves: { dialog: Element; before: Layout; at: number }[] = []

/** Whether a press was aimed at what an open dialog had there before a message came or went and moved it. */
export function aimedBefore(press: Press) {
  moves = moves.filter(({ dialog }) => dialog.isConnected)
  return moves.some(({ dialog, before, at }) => {
    const aimed = press.timeStamp < at + SETTLE_MS ? controlAt(before, press) : undefined
    return aimed !== undefined && aimed !== controlAt(layoutOf(dialog), press)
  })
}

/** What the messages of a corner take: the front one, 14 px of each of up to two behind it, and the margins. */
function pileHeight(pile: HTMLElement) {
  const front = pile.querySelector<HTMLElement>("[data-front=true]")
  if (!front) return 0
  const height = Number.parseFloat(front.style.getPropertyValue("--initial-height")) || 0
  return height + (Math.min(pile.childElementCount, 3) - 1) * 14 + 24 + 16
}

/** Where somebody is typing in the dialog, unless it is scrolled out of sight. */
function fieldInSight(dialog: HTMLElement) {
  const field = dialog.querySelector("input:focus, textarea:focus")
  if (!field) return null
  const [seen, box] = [dialog.getBoundingClientRect(), field.getBoundingClientRect()]
  return box.bottom > seen.top && box.top < seen.bottom ? field : null
}

/**
 * Publishes how much of the bottom of the screen the messages take, so that no dialog has its buttons under them
 * (`--toast-clear`, index.css). The buttons that were in sight, and the field where somebody types, stay in sight.
 */
export function makeRoom(corners: Iterable<HTMLElement>) {
  const root = document.documentElement
  const room = `${Math.max(0, ...[...corners].map(pileHeight))}px`
  if (root.style.getPropertyValue("--toast-room") === room) return
  const dialogs = [...document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"][data-state="open"]')].map((dialog) => ({
    dialog,
    before: layoutOf(dialog),
    atEnd: dialog.scrollHeight - dialog.clientHeight - dialog.scrollTop < 2,
    field: fieldInSight(dialog),
  }))
  root.style.setProperty("--toast-room", room)
  const at = new Event("moved").timeStamp
  moves = moves.filter((move) => at < move.at + SETTLE_MS)
  for (const { dialog, before, atEnd, field } of dialogs) {
    if (Math.abs(dialog.getBoundingClientRect().bottom - before.box.bottom) < 1) continue
    moves.push({ dialog, before, at })
    if (atEnd) dialog.scrollTop = dialog.scrollHeight
    field?.scrollIntoView({ block: "nearest" })
  }
}
