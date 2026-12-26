import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"
import { toast } from "sonner"
import { Toaster } from "@/components/ui/sonner"
import { ThemeProvider } from "@/lib/theme"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select"

describe("modal menu", () => {
  it("makes the page behind inert while open and gives focus back to the trigger", async () => {
    const user = userEvent.setup()
    const root = document.createElement("div")
    root.id = "root"
    document.body.appendChild(root)
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>One</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
      { container: root.appendChild(document.createElement("div")) },
    )
    const trigger = screen.getByRole("button", { name: "Open menu" })
    expect(root).not.toHaveAttribute("inert")
    await user.click(trigger)
    expect(await screen.findByRole("menu")).toBeInTheDocument()
    expect(root).toHaveAttribute("inert")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument())
    expect(root).not.toHaveAttribute("inert")
    await waitFor(() => expect(trigger).toHaveFocus())
    root.remove()
  })
})

describe("select", () => {
  it("never leaves the page inert, closed or after use", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    window.HTMLElement.prototype.hasPointerCapture ??= () => false
    window.HTMLElement.prototype.releasePointerCapture ??= () => {}
    window.HTMLElement.prototype.scrollIntoView ??= () => {}
    const root = document.createElement("div")
    root.id = "root"
    document.body.appendChild(root)
    const { unmount } = render(
      <Select defaultValue="a">
        <SelectTrigger aria-label="Venue"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="a">A</SelectItem><SelectItem value="b">B</SelectItem></SelectContent>
      </Select>,
      { container: root.appendChild(document.createElement("div")) },
    )
    expect(root).not.toHaveAttribute("inert")
    await user.click(screen.getByRole("combobox", { name: "Venue" }))
    await user.click(await screen.findByRole("option", { name: "B" }))
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument())
    expect(root).not.toHaveAttribute("inert")
    unmount()
    root.remove()
  })
})

/** The page as `main.tsx` mounts it: what is rendered lives in #root. */
function renderPage(ui: React.ReactElement) {
  const root = document.createElement("div")
  root.id = "root"
  document.body.appendChild(root)
  return render(<ThemeProvider>{ui}<Toaster /></ThemeProvider>, { container: root })
}

function renderMenu() {
  renderPage(
    <main>
      <button type="button">Behind</button>
      <DropdownMenu>
        <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
        <DropdownMenuContent><DropdownMenuItem>One</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
    </main>,
  )
}

describe("what is behind an open menu or list", () => {
  // What a browser does with a finger: it clicks when the finger lifts, unless `touchend` is refused.
  function finger(node: Element, pointerType = "touch") {
    fireEvent.pointerDown(document.documentElement, { pointerType })
    return () => {
      if (fireEvent.touchEnd(node)) fireEvent.click(node)
    }
  }

  afterEach(() => {
    act(() => void toast.dismiss())
    vi.restoreAllMocks()
    document.getElementById("root")?.remove()
  })

  it("leaves out a message, so that a screen reader reads it", async () => {
    const user = userEvent.setup()
    renderMenu()
    await user.click(screen.getByRole("button", { name: "Open menu" }))
    await screen.findByRole("menu")
    act(() => void toast.success("Saved"))
    expect((await screen.findByText("Saved")).closest("[inert], [aria-hidden=true]")).toBeNull()
    expect(screen.getByText("Behind").closest("[inert]")).not.toBeNull()
  })

  it("takes a click as soon as the menu starts to close, and leaves the focus where it was put", async () => {
    const user = userEvent.setup()
    // jsdom runs no animation. Radix keeps the content mounted while the closed state has one of its own.
    const real = window.getComputedStyle
    vi.spyOn(window, "getComputedStyle").mockImplementation((node, pseudo) => {
      const style = real(node, pseudo)
      if (node.getAttribute("role") !== "menu") return style
      return new Proxy(style, { get: (of, key) => (key === "animationName" ? node.getAttribute("data-state") : Reflect.get(of, key, of)) })
    })
    renderMenu()
    await user.click(screen.getByRole("button", { name: "Open menu" }))
    const menu = await screen.findByRole("menu")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(menu).toHaveAttribute("data-state", "closed"))
    expect(menu).toBeInTheDocument()
    const behind = screen.getByText("Behind")
    await waitFor(() => expect(behind.closest("[inert]")).toBeNull())
    const pressed = vi.fn()
    behind.addEventListener("click", pressed)
    finger(behind)()
    expect(pressed).toHaveBeenCalledTimes(1)
    await user.click(behind)
    fireEvent(menu, Object.assign(new Event("animationend", { bubbles: true }), { animationName: "closed" }))
    await waitFor(() => expect(menu).not.toBeInTheDocument())
    await act(() => new Promise((done) => setTimeout(done, 0)))
    expect(behind).toHaveFocus()
  })

  it("leaves inert what already was", async () => {
    const user = userEvent.setup()
    renderPage(
      <DropdownMenu>
        <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
        <DropdownMenuContent><DropdownMenuItem>One</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>,
    )
    const already = document.createElement("div")
    already.setAttribute("inert", "")
    document.getElementById("root")!.append(already)
    await user.click(screen.getByRole("button", { name: "Open menu" }))
    await screen.findByRole("menu")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument())
    expect([...document.querySelectorAll("[inert]")]).toEqual([already])
  })

  it("includes the dialog that a select is in, until the list closes", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    renderPage(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Body</DialogDescription>
          <input aria-label="Name" />
          <Select defaultValue="a">
            <SelectTrigger aria-label="Zone"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="a">A</SelectItem><SelectItem value="b">B</SelectItem></SelectContent>
          </Select>
        </DialogContent>
      </Dialog>,
    )
    const name = screen.getByLabelText("Name")
    expect(name.closest("[inert]")).toBeNull()
    await user.click(screen.getByRole("combobox", { name: "Zone" }))
    const option = await screen.findByRole("option", { name: "B" })
    expect(name.closest("[aria-hidden=true]")).not.toBeNull()
    expect(name.closest("[inert]")).not.toBeNull()
    await user.click(option)
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Zone" })).toHaveFocus())
    expect(document.querySelector("[inert]")).toBeNull()
  })

  it.each([
    ["finger", "menu"],
    ["finger", "list"],
    ["pen", "menu"],
    ["pen that sends no touch events", "menu"],
  ])("lets the tap of a %s that closes a %s press nothing else, and takes the next one", async (tool, kind) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const pressed = vi.fn()
    renderPage(
      <main>
        <button type="button" onClick={pressed}>Behind</button>
        <DropdownMenu>
          <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
          <DropdownMenuContent><DropdownMenuItem>One</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
        <Select defaultValue="a">
          <SelectTrigger aria-label="Open list"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="a">A</SelectItem></SelectContent>
        </Select>
      </main>,
    )
    const popup = kind === "menu" ? "menu" : "listbox"
    await user.click(screen.getByRole(kind === "menu" ? "button" : "combobox", { name: `Open ${kind}` }))
    await screen.findByRole(popup)
    await act(() => new Promise((done) => setTimeout(done, 0)))
    const lift = finger(screen.getByText("Behind"), tool === "finger" ? "touch" : "pen")
    await waitFor(() => expect(screen.queryByRole(popup)).not.toBeInTheDocument())
    if (!tool.includes("no touch")) lift()
    expect(pressed).not.toHaveBeenCalled()
    finger(screen.getByText("Behind"))()
    expect(pressed).toHaveBeenCalledTimes(1)
  })
})
