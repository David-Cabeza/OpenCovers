"use client"

import * as React from "react"
import { t } from "@/i18n"
import { cn } from "cn"
import { XIcon } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"

import { Button } from "@/components/ui/button"
import { aimedBefore, type Press } from "./toast-room"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

// The field where somebody types stays active when a press was aimed at what a message has just moved.
const keepFocus = (event: React.MouseEvent) => {
  if (aimedBefore(event)) event.preventDefault()
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/50 dark:bg-black/70 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
        className
      )}
      onMouseDown={keepFocus}
      {...props}
    />
  )
}

// A dialog opened from a menu item has that item as the active element, and the item is gone by
// the time the dialog closes; the menu's trigger is where the keyboard user was.
function focusReturnTarget(): HTMLElement | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || active === document.body) return null
  const menu = active.closest('[role="menu"]')
  const triggerId = menu?.getAttribute("aria-labelledby")
  const trigger = triggerId ? document.getElementById(triggerId) : null
  return trigger ?? active
}

// Mounts with the open dialog and reads the focus while rendering, before anything in it can take the focus. An effect
// is too late: StrictMode runs effects a second time, after a field has focused itself.
function RememberFocus({ into }: { into: React.RefObject<HTMLElement | null> }) {
  const [target] = React.useState(focusReturnTarget)
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  React.useLayoutEffect(() => {
    into.current = target
  }, [into, target])
  return null
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  onCloseAutoFocus,
  onInteractOutside,
  onPointerDownCapture,
  onClickCapture,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
}) {
  // Dialogs are controlled and have no DialogTrigger, so Radix has nowhere to return focus to.
  const returnTo = React.useRef<HTMLElement | null>(null)
  const pressed = React.useRef<Press | null>(null)
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[min(-50%,calc(50dvh-var(--toast-clear,0px)-100%))] gap-4 overflow-y-auto rounded-xl border bg-background p-6 shadow-lg max-h-[calc(100dvh-1rem-max(1rem,var(--toast-clear,0px)))] duration-200 outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 sm:max-w-lg",
          className
        )}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event)
          if (event.defaultPrevented) return
          const target = returnTo.current
          if (target?.isConnected) {
            event.preventDefault()
            target.focus()
          }
        }}
        onInteractOutside={(event) => {
          onInteractOutside?.(event)
          // A toast is drawn outside the dialog, but dismissing it is not a way of leaving the dialog.
          if (event.target instanceof Element && event.target.closest("[data-sonner-toaster]")) event.preventDefault()
          // Aimed at a button that a message has just moved from under the finger.
          const press = event.detail.originalEvent
          if (press instanceof MouseEvent && aimedBefore(press)) event.preventDefault()
        }}
        onPointerDownCapture={(event) => {
          pressed.current = { timeStamp: event.timeStamp, clientX: event.clientX, clientY: event.clientY }
          onPointerDownCapture?.(event)
        }}
        onMouseDownCapture={keepFocus}
        onClickCapture={(event) => {
          // The same tap on another button. A key and a program that reads the screen press the one they mean.
          if (event.detail !== 0 && pressed.current && aimedBefore(pressed.current)) {
            event.preventDefault()
            event.stopPropagation()
          } else onClickCapture?.(event)
        }}
        {...props}
      >
        <RememberFocus into={returnTo} />
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="absolute top-3 right-3 coarse:top-1 coarse:right-1 rounded-xs p-1.5 coarse:p-3.5 opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-hidden disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">{t("common.close")}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-left", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">{t("common.close")}</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("font-display text-xl leading-tight", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
