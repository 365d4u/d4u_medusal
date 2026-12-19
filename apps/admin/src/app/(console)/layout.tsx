'use client'

import * as React from 'react'
import { StaffSessionProvider } from '@/lib/session-context'
import { AdminShell } from '@/components/layout/admin-shell'

export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <StaffSessionProvider>
      <AdminShell>{children}</AdminShell>
    </StaffSessionProvider>
  )
}
