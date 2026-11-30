import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[var(--radius-control)] text-[length:var(--text-body)] leading-[var(--leading-body)] font-medium tracking-[var(--tracking-label)] whitespace-nowrap select-none touch-manipulation transition-[transform,scale,background-color,color,box-shadow,opacity] duration-[var(--dur-hover)] ease-[var(--ease-out)] disabled:pointer-events-none disabled:opacity-60 disabled:active:scale-100 aria-invalid:shadow-[0_0_0_1px_var(--red-11)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 active:not-disabled:scale-[0.97]",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--primary-bg)] text-[var(--primary-fg)] shadow-[var(--shadow-primary)] hover:bg-[var(--primary-hover)] dark:disabled:opacity-100 dark:disabled:bg-[var(--ink-4)] dark:disabled:text-[var(--ink-10)] dark:disabled:shadow-none",
        destructive:
          "bg-[var(--red-9)] text-[var(--red-contrast)] shadow-[var(--shadow-destructive)] hover:brightness-95",
        outline:
          "border-0 bg-[var(--control-bg)] text-[var(--ink-12)] shadow-[var(--shadow-button)] hover:bg-[var(--control-hover)]",
        secondary:
          "border-0 bg-[var(--control-bg)] text-[var(--ink-12)] shadow-[var(--shadow-button)] hover:bg-[var(--control-hover)]",
        ghost:
          "bg-transparent text-[var(--ink-11)] shadow-none hover:bg-[var(--row-hover)] hover:text-[var(--ink-12)] disabled:opacity-40",
        link: "bg-transparent text-[var(--ink-12)] shadow-none underline-offset-4 hover:underline active:not-disabled:scale-100! active:not-disabled:transform-none!",
      },
      size: {
        default: "h-[var(--control-h)] px-3.5 has-[>svg]:pl-3",
        xs: "h-[var(--control-h-inline)] gap-1 rounded-[var(--radius-control)] px-2.5 text-xs has-[>svg]:pl-2 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-[var(--control-h-compact)] gap-1.5 px-3 has-[>svg]:pl-2.5",
        lg: "h-[var(--control-h)] px-4 has-[>svg]:pl-3.5",
        icon: "size-[var(--control-h)] active:not-disabled:scale-[0.94] touch-target",
        "icon-xs":
          "size-[var(--control-h-icon)] rounded-[var(--radius-control)] active:not-disabled:scale-[0.92] [&_svg:not([class*='size-'])]:size-3.5 touch-target",
        "icon-sm":
          "size-[var(--control-h-compact)] active:not-disabled:scale-[0.94] touch-target",
        "icon-lg":
          "size-[var(--control-h)] active:not-disabled:scale-[0.94] touch-target",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

const Button = React.forwardRef<
  HTMLElement,
  React.ComponentProps<"button"> &
    VariantProps<typeof buttonVariants> & {
      asChild?: boolean
    }
>(function Button(
  {
    className,
    variant = "default",
    size = "default",
    asChild = false,
    ...props
  },
  ref,
) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      ref={ref as React.Ref<HTMLButtonElement>}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
})

export { Button, buttonVariants }
