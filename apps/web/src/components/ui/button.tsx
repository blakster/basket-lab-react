import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[var(--radius-control)] text-[length:var(--text-body)] leading-[var(--leading-body)] font-medium tracking-[var(--tracking-label)] whitespace-nowrap select-none touch-manipulation transition-[transform,background-color,color,box-shadow,opacity] duration-[var(--dur-hover)] ease-[var(--ease-out)] disabled:pointer-events-none disabled:opacity-60 aria-invalid:shadow-[0_0_0_1px_var(--red-11)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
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
        link: "bg-transparent text-[var(--ink-12)] shadow-none underline-offset-4 hover:underline active:not-disabled:transform-none!",
      },
      size: {
        default: "h-[var(--control-h)] px-3.5 has-[>svg]:pl-3",
        xs: "h-[var(--control-h-inline)] gap-1 rounded-[var(--radius-control)] px-2.5 text-xs has-[>svg]:pl-2 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-[var(--control-h-compact)] gap-1.5 px-3 has-[>svg]:pl-2.5",
        lg: "h-[var(--control-h)] px-4 has-[>svg]:pl-3.5",
        icon: "size-[var(--control-h)] touch-target",
        "icon-xs":
          "size-[var(--control-h-icon)] rounded-[var(--radius-control)] [&_svg:not([class*='size-'])]:size-3.5 touch-target",
        "icon-sm":
          "size-[var(--control-h-compact)] touch-target",
        "icon-lg":
          "size-[var(--control-h)] touch-target",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

type IconButtonSize = "icon" | "icon-xs" | "icon-sm" | "icon-lg"

type ButtonProps = Omit<React.ComponentProps<"button">, "size"> &
  Omit<VariantProps<typeof buttonVariants>, "size"> & (
    | { size?: "default" | "xs" | "sm" | "lg" | null }
    | { size: IconButtonSize; "aria-label": string }
    | { size: IconButtonSize; "aria-labelledby": string }
  )

function isIconButtonSize(size: ButtonProps["size"]): size is IconButtonSize {
  return size === "icon" || size === "icon-xs" || size === "icon-sm" || size === "icon-lg"
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    className,
    variant = "default",
    size = "default",
    type = "button",
    ...props
  },
  ref,
) {
  const accessibleNameProps = props as {
    "aria-label"?: string
    "aria-labelledby"?: string
  }

  if (isIconButtonSize(size)) {
    const labelledBy = accessibleNameProps["aria-labelledby"]?.trim()
    const label = accessibleNameProps["aria-label"]?.trim()
    const hasAccessibleName = Boolean(labelledBy || label)

    if (!hasAccessibleName) {
      throw new Error("Icon buttons need a non-empty accessible name")
    }
  }

  return (
    <button
      ref={ref}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      type={type}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
})

export { Button, buttonVariants }
