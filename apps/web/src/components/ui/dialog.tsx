import * as React from "react"
import { XIcon } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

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

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(function DialogOverlay({ className, ...props }, ref) {
  return (
    <DialogPrimitive.Overlay
      ref={ref}
      data-slot="dialog-overlay"
      className={cn(
        "dialog-overlay fixed inset-0 z-[100] bg-[var(--backdrop)] backdrop-blur-[2px]",
        className
      )}
      {...props}
    />
  )
})

const INTERACTIVE_SELECTOR =
  'button:not([data-slot="dialog-sheet-handle"]), input, select, textarea, a, label, [role="button"], [role="option"], [role="checkbox"], [role="radio"], [role="tab"]'

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    showCloseButton?: boolean
  }
>(function DialogContent({
  className,
  children,
  showCloseButton = true,
  ...props
}, ref) {
  const sheetRef = React.useRef<HTMLDivElement | null>(null)
  const closeRef = React.useRef<HTMLButtonElement | null>(null)
  const closeTimerRef = React.useRef<number | null>(null)
  const resetTimerRef = React.useRef<number | null>(null)
  const dragState = React.useRef<{
    pointerId: number
    startY: number
    fromHandle: boolean
    dragging: boolean
    moved: boolean
    offsetY: number
    samples: Array<{ t: number; y: number }>
  } | null>(null)

  React.useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current)
      }
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current)
      }
    }
  }, [])

  const clearResetTimer = () => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current)
      resetTimerRef.current = null
    }
  }

  const setMergedRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      sheetRef.current = node
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref],
  )

  const isPhone = () =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 47.99rem)").matches

  const reducedMotion = () =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!showCloseButton || !isPhone() || event.button > 0) return
    const target = event.target as HTMLElement | null
    const fromHandle = Boolean(target?.closest('[data-slot="dialog-sheet-handle"]'))
    const fromHeader = Boolean(target?.closest('[data-slot="dialog-header"], .editor-header'))
    if (!fromHandle && (!fromHeader || target?.closest(INTERACTIVE_SELECTOR))) return
    clearResetTimer()
    if (sheetRef.current) sheetRef.current.style.transition = ""
    dragState.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      fromHandle,
      dragging: fromHandle,
      moved: false,
      offsetY: 0,
      samples: [{ t: performance.now(), y: event.clientY }],
    }
    if (fromHandle) {
      sheetRef.current?.setPointerCapture?.(event.pointerId)
    }
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = dragState.current
    if (!state || state.pointerId !== event.pointerId) return
    const dy = event.clientY - state.startY
    if (!state.dragging) {
      if (Math.abs(dy) <= 4) return
      if (dy < 0) {
        dragState.current = null
        return
      }
      state.dragging = true
      sheetRef.current?.setPointerCapture?.(event.pointerId)
    }
    if (Math.abs(dy) > 4) state.moved = true
    const now = performance.now()
    state.samples.push({ t: now, y: event.clientY })
    const cutoff = now - 100
    while (state.samples.length > 2 && state.samples[0]!.t < cutoff) {
      state.samples.shift()
    }
    const offset =
      dy < 0
        ? -((1 - 1 / (-dy * 0.55 / 32 + 1)) * 32)
        : dy
    state.offsetY = offset
    if (sheetRef.current) {
      sheetRef.current.style.translate = `0 ${offset.toFixed(1)}px`
    }
  }

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const state = dragState.current
    if (!state || state.pointerId !== event.pointerId) return
    dragState.current = null
    const node = sheetRef.current
    if (!node) return

    if (state.fromHandle && !state.moved && !cancelled) {
      node.style.translate = ""
      closeRef.current?.click()
      return
    }

    if (!state.dragging) return

    const first = state.samples[0]!
    const last = state.samples[state.samples.length - 1]!
    const dt = Math.max(1, last.t - first.t)
    const velocity = (last.y - first.y) / dt
    const threshold = Math.min(64, node.offsetHeight * 0.15)
    const flickClose = state.offsetY >= 16 && velocity > 0.11
    const shouldClose = !cancelled && (state.offsetY > threshold || flickClose)

    if (shouldClose) {
      if (reducedMotion()) {
        node.style.translate = ""
        closeRef.current?.click()
        return
      }
      node.style.transition = "translate 260ms var(--ease-drawer)"
      node.style.translate = `0 ${node.offsetHeight + 48}px`
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null
        closeRef.current?.click()
      }, 260)
    } else {
      if (reducedMotion()) {
        node.style.translate = ""
        return
      }
      node.style.transition = "translate 400ms var(--ease-drawer)"
      node.style.translate = "0 0px"
      clearResetTimer()
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null
        if (sheetRef.current) {
          sheetRef.current.style.transition = ""
          sheetRef.current.style.translate = ""
        }
      }, 400)
    }
  }

  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={setMergedRef}
        data-slot="dialog-content"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => finishDrag(event, false)}
        onPointerCancel={(event) => finishDrag(event, true)}
        onLostPointerCapture={(event) => {
          if (event.target === sheetRef.current) finishDrag(event, true)
        }}
        className={cn(
          "dialog-content surface-overlay fixed inset-x-0 bottom-0 z-[100] flex flex-col w-full max-h-[calc(100dvh-24px)] overflow-visible overscroll-contain rounded-t-[var(--radius-sheet)] border-0 bg-[var(--overlay-surface)] p-0 shadow-[var(--shadow-modal)] md:inset-auto md:top-[50%] md:left-[50%] md:max-w-[calc(100%-2rem)] md:max-h-[calc(100dvh-2rem)] md:translate-x-[-50%] md:translate-y-[-50%] md:rounded-[var(--radius-container)] sm:max-w-lg",
          className
        )}
        {...props}
      >
        <div className="dialog-sheet-body flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-5 max-md:touch-pan-y in-[.basket-editor]:gap-0 in-[.basket-editor]:overflow-hidden in-[.basket-editor]:p-0">
          {children}
        </div>
        {showCloseButton && (
          <DialogPrimitive.Close
            ref={closeRef}
            data-slot="dialog-sheet-handle"
            aria-label="Close"
            className="dialog-sheet-handle h-11 w-[88px]"
          >
            <span className="dialog-sheet-pill h-[5px] w-9" aria-hidden="true" />
          </DialogPrimitive.Close>
        )}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="dialog-close-desktop absolute top-4 right-4 grid size-[var(--control-h-icon)] place-items-center rounded-[var(--radius-control)] text-[var(--ink-10)] transition-[color,background-color,transform] duration-[var(--dur-hover)] ease-[var(--ease-out)] hover:bg-[var(--row-selected)] hover:text-[var(--ink-12)] disabled:pointer-events-none touch-target [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
})

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("dialog-header-band flex flex-col gap-1 text-left", className)}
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
        "dialog-footer-band flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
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
      className={cn("text-[length:var(--text-title)] leading-[var(--leading-title)] font-medium text-[var(--ink-12)]", className)}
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
      className={cn("text-[length:var(--text-body)] leading-[var(--leading-body)] text-[var(--ink-11)]", className)}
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
