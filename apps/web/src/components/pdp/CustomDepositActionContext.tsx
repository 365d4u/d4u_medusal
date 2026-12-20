'use client'

import { createContext, useContext } from 'react'

export interface CustomDepositActionContextValue {
  eligible: boolean
  depositAmountLabel: string | null
  busy: boolean
  onStartDeposit: (triggerEl?: HTMLElement | null) => void
}

const CustomDepositActionContext =
  createContext<CustomDepositActionContextValue | null>(null)

export const CustomDepositActionProvider = CustomDepositActionContext.Provider

export function useCustomDepositAction(): CustomDepositActionContextValue | null {
  return useContext(CustomDepositActionContext)
}
