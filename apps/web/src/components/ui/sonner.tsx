"use client"

import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useEffect, useRef } from "react"
import { useToasterEpoch } from "@/hooks/use-account-messages"
import { useT } from "@/i18n"
import { useTheme } from "@/lib/theme"
import { toast, Toaster as Sonner, type ToasterProps } from "sonner"
import { makeRoom } from "./toast-room"

// An error toast often carries the only explanation of what failed, so it stays until it is dismissed. The same
// message replaces itself instead of piling up while the same failure repeats.
const toastError = toast.error
toast.error = (message, data) =>
  toastError(message, {
    duration: Infinity,
    id: typeof message === "string" ? `error:${message}` : undefined,
    ...data,
  })

// Marks the page while a toast shows and publishes the height it takes, so a dialog can stay above it (index.css).
function useToastRoom(region: React.RefObject<HTMLElement | null>) {
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    const node = region.current
    if (!node) return
    const root = document.documentElement
    const clear = () => {
      root.removeAttribute("data-toast")
      root.style.removeProperty("--toast-height")
    }
    const publish = () => {
      const corners = node.querySelectorAll<HTMLElement>("[data-sonner-toaster]")
      // Sonner gives the messages behind the front one the height of the newest message on the page. With messages in
      // two corners that is another corner's, and an empty box showed behind a shorter one.
      for (const corner of corners) {
        const front = corner.querySelector<HTMLElement>("[data-front=true]")?.style.getPropertyValue("--initial-height")
        if (front && front !== corner.style.getPropertyValue("--front-toast-height")) {
          corner.style.setProperty("--front-toast-height", front)
        }
      }
      makeRoom(corners)
      const list = corners[0]
      if (!list) return clear()
      // Up to two older toasts stack behind the front one, and each shows 14 px above it.
      const stacked = Math.max(0, Math.min(list.childElementCount, 3) - 1) * 14
      root.style.setProperty("--toast-height", `calc(${list.style.getPropertyValue("--front-toast-height") || "0px"} + ${stacked}px)`)
      root.setAttribute("data-toast", "")
    }
    publish()
    const observer = new MutationObserver(publish)
    observer.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ["style"] })
    return () => {
      observer.disconnect()
      clear()
      makeRoom([])
    }
  }, [region])
}

// A button of a message goes away under the finger, so no browser event says that it left the list, and the messages
// would stay unfolded over the buttons of the screen.
const foldAfterButton = (event: React.MouseEvent) =>
  (event.target as Element)
    .closest("[data-button], [data-close-button]")
    ?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }))

const Toaster = (props: ToasterProps) => <AccountToaster key={useToasterEpoch()} {...props} />

const AccountToaster = ({ ...props }: ToasterProps) => {
  const { resolvedTheme } = useTheme()
  const t = useT()
  const region = useRef<HTMLElement>(null)
  useToastRoom(region)

  return (
    <div className="contents" onClick={foldAfterButton}>
      <Sonner
        ref={region}
        theme={resolvedTheme}
        className="toaster group"
        closeButton
        containerAriaLabel={t("common.notifications")}
        // Sonner draws the close button at 20 px. The pseudo-element widens its hit area, not what is drawn: 24 px with
        // a mouse and 44 px with a finger. Insets count from inside the 1 px border, and the coarse ones lean right
        // because at 320 px the button sits 10 px from the screen edge.
        toastOptions={{
          closeButtonAriaLabel: t("common.close"),
          classNames: {
            closeButton: "before:absolute before:-inset-[3px] coarse:before:-inset-y-[13px] coarse:before:-left-[11px] coarse:before:-right-[15px] before:content-['']",
            // Drawn at 24 px too: 44 px high with a finger.
            actionButton: "relative coarse:before:absolute coarse:before:-inset-x-1 coarse:before:-inset-y-[10px] coarse:before:content-['']",
          },
        }}
        icons={{
          success: <CircleCheckIcon className="size-4" />,
          info: <InfoIcon className="size-4" />,
          warning: <TriangleAlertIcon className="size-4" />,
          error: <OctagonXIcon className="size-4" />,
          loading: <Loader2Icon className="size-4 animate-spin" />,
        }}
        style={
          {
            "--normal-bg": "var(--popover)",
            "--normal-text": "var(--popover-foreground)",
            "--normal-border": "var(--border)",
            "--border-radius": "var(--radius)",
          } as React.CSSProperties
        }
        {...props}
      />
    </div>
  )
}

export { Toaster }
