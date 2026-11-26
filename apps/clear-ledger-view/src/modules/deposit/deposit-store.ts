import { create } from 'zustand'

export const useDepositUpdates = create<{
  change: number
  reviewCount: number
  invalidate: () => void
  setCount: (value: number) => void
}>((set) => ({
  change: 0,
  reviewCount: 0,
  invalidate: () => set(({ change }) => ({ change: change + 1 })),
  setCount: (reviewCount) => set({ reviewCount }),
}))
