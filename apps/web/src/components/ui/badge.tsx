import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "inline-flex h-[var(--badge-h)] w-fit shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-full border-0 px-2 text-xs leading-[var(--badge-h)] font-medium tabular-nums whitespace-nowrap transition-[color,background-color,box-shadow] duration-[var(--dur-hover)] ease-[var(--ease-out)] [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--control-bg)] text-[var(--ink-11)] shadow-[var(--shadow-button)]",
        destructive:
          "bg-[var(--red-3)] text-[var(--red-11)] shadow-[var(--shadow-badge)]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants>) {
  return (
    <span
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
