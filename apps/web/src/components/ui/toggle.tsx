import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Toggle as TogglePrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

const toggleVariants = cva(
  "inline-flex items-center justify-center gap-1.5 rounded-full text-[length:var(--text-body)] leading-[var(--leading-body)] font-medium tracking-[var(--tracking-label)] whitespace-nowrap text-[var(--ink-11)] transition-[color,background-color,box-shadow,transform,scale] duration-[var(--dur-hover)] ease-[var(--ease-out)] active:not-disabled:scale-[0.97] hover:text-[var(--ink-12)] disabled:pointer-events-none disabled:opacity-60 data-[state=on]:bg-[var(--control-bg)] data-[state=on]:text-[var(--ink-12)] data-[state=on]:shadow-[var(--shadow-toggle)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline:
          "bg-[var(--control-bg)] text-[var(--ink-12)] shadow-[var(--shadow-button)] hover:bg-[var(--control-hover)]",
      },
      size: {
        default: "h-[var(--control-h-pill)] px-2.5",
        sm: "h-[var(--control-h-inline)] px-2 text-xs",
        lg: "h-[var(--control-h)] px-3",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Toggle({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof TogglePrimitive.Root> &
  VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive.Root
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Toggle, toggleVariants }
