import { clsx, type ClassValue } from 'clsx'
import type { JSX } from 'one/jsx-runtime'
import { twMerge } from 'tailwind-merge'

export type HostProps<Tag extends keyof JSX.IntrinsicElements> = JSX.IntrinsicElements[Tag]
export type PartClassName<State> = string | ((state: State) => string | undefined) | undefined

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function partClassName<State>(base: string, className?: PartClassName<State>): string | ((state: State) => string) {
  return typeof className === 'function' ? (state: State) => cn(base, className(state)) : cn(base, className)
}
