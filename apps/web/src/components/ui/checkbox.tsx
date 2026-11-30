"use client"

import * as React from "react"
import { CheckIcon } from "lucide-react"
import { Checkbox as CheckboxPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer size-[18px] shrink-0 rounded-[var(--radius-sm)] border-[1.5px] border-[var(--ink-6)] bg-transparent transition-[background-color,border-color,box-shadow,transform,scale] duration-[var(--dur-hover)] ease-[var(--ease-out)] active:scale-[0.94] disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-[var(--red-11)] data-[state=checked]:border-[var(--ink-12)] data-[state=checked]:bg-[var(--ink-12)] data-[state=checked]:text-[var(--ink-1)] touch-target",
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current"
      >
        <CheckIcon className="size-3.5" strokeWidth={2.25} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
