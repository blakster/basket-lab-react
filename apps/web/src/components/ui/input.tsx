import * as React from "react"

import { cn } from "@/lib/utils"

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(function Input({ className, type, ...props }, ref) {
  return (
    <input
      type={type}
      ref={ref}
      data-slot="input"
      className={cn(
        "h-[var(--control-h)] w-full min-w-0 rounded-[var(--radius-control)] border-0 bg-[var(--ink-3)] px-3 py-1 text-[length:var(--text-field)] leading-[var(--leading-body)] text-[var(--ink-12)] shadow-none transition-[background-color,box-shadow,color] duration-[var(--dur-hover)] ease-[var(--ease-out)] file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-[var(--ink-10)] disabled:cursor-not-allowed disabled:opacity-60",
        "focus:bg-[var(--ink-4)] focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--focus-ring)]",
        "aria-invalid:shadow-[0_0_0_1px_var(--red-11)]",
        className
      )}
      {...props}
    />
  )
})

export { Input }
