import { cva } from "class-variance-authority"

const toggleVariants = cva(
  "inline-flex items-center justify-center gap-1.5 rounded-full text-[length:var(--text-body)] leading-[var(--leading-body)] font-medium tracking-[var(--tracking-label)] whitespace-nowrap text-[var(--ink-11)] transition-[color,background-color,box-shadow,transform] duration-[var(--dur-hover)] ease-[var(--ease-out)] hover:text-[var(--ink-12)] disabled:pointer-events-none disabled:opacity-60 data-[state=on]:bg-[var(--control-bg)] data-[state=on]:text-[var(--ink-12)] data-[state=on]:shadow-[var(--shadow-toggle)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 bg-transparent h-[var(--control-h-pill)] px-2.5",
)

export { toggleVariants }
