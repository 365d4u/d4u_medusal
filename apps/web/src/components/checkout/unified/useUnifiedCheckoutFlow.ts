'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  clearCheckoutDraft,
  restoreCheckoutDraft,
  saveCheckoutDraft,
  saveCheckoutDraftKeepalive,
  subscribeDraftGenChanged,
  type CheckoutDraft,
  type CheckoutDraftKind,
  type SaveCheckoutDraftOptions,
} from '@/lib/checkout-draft'
import {
  ADDRESS_FIELD_ORDER,
  type CheckoutAddressShape,
} from '@/lib/checkout-validation'

export interface ReactHookSubset {
  useState: typeof useState
  useCallback: typeof useCallback
  useRef: typeof useRef
  useEffect: typeof useEffect
}

export function detectApplePaySupport(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const win = window as {
      ApplePaySession?: { canMakePayments?: () => boolean }
    }
    return Boolean(win.ApplePaySession?.canMakePayments?.())
  } catch {
    return false
  }
}

export function normalizeCheckoutAddressDraft(
  addr?: Partial<CheckoutAddressShape> | null
): CheckoutAddressShape {
  return {
    first_name: addr?.first_name ?? '',
    last_name: addr?.last_name ?? '',
    address_1: addr?.address_1 ?? '',
    address_2: addr?.address_2 ?? '',
    city: addr?.city ?? '',
    province: addr?.province ?? '',
    postal_code: addr?.postal_code ?? '',
    country_code: (addr?.country_code || 'US').toUpperCase(),
    phone: addr?.phone ?? '',
  }
}

export function mergeCheckoutAddressWithDraft<T extends CheckoutAddressShape>(
  server: T,
  draft?: CheckoutAddressShape
): T {
  if (!draft) return server
  const hasDraftValue =
    ADDRESS_FIELD_ORDER.some((k) => k !== 'country_code' && Boolean(draft[k]?.trim())) ||
    (Boolean(draft.country_code?.trim()) && draft.country_code.trim().toUpperCase() !== 'US')
  if (!hasDraftValue) return server
  const next = { ...server }
  for (const key of ADDRESS_FIELD_ORDER) {
    if (key === 'country_code') {
      next.country_code = (draft.country_code?.trim() || server.country_code || 'US').toUpperCase()
    } else if (key === 'address_2') {
      next.address_2 = draft.address_1?.trim()
        ? draft.address_2
        : draft.address_2 || server.address_2
    } else {
      next[key] = draft[key]?.trim() ? draft[key] : server[key]
    }
  }
  return next
}

export interface UnifiedDraftTarget {
  kind: CheckoutDraftKind
  target: string
}

export interface UnifiedDraftApi {
  save?: typeof saveCheckoutDraft
  saveKeepalive?: typeof saveCheckoutDraftKeepalive
  restore?: typeof restoreCheckoutDraft
  clear?: typeof clearCheckoutDraft
  subscribeGenChanged?: typeof subscribeDraftGenChanged
}

export interface UseUnifiedCheckoutFlowOptions<TMethod extends string> {
  initialMethod?: TMethod | null
  debounceMs?: number
  disabled?: boolean
  resolveDraftTarget: () => UnifiedDraftTarget | null
  getDraftSnapshot: () => CheckoutDraft
  canPersistDraft: () => boolean
  canCommitDraft?: (target: UnifiedDraftTarget, startEpoch: number) => boolean
  canRestoreOnPageShow?: () => boolean
  onRestoreDraft?: (draft: CheckoutDraft, target: UnifiedDraftTarget) => void
  onPageShowPersisted?: () => boolean | void
  onSessionReset?: () => void
  subscribeSessionChange?: (listener: () => void) => () => void
  draftWatchDeps?: readonly unknown[]
  draftApi?: UnifiedDraftApi
  getEpoch?: () => number
}

export interface UnifiedDraftController {
  editVersionRef: { current: number }
  inFlightVersionRef: { current: number }
  confirmedVersionRef: { current: number }
  leaveFlushedVersionRef: { current: number }
  markEdited: () => number
  hasUnconfirmedEdits: () => boolean
  hasUnsentEdits: () => boolean
  confirmVersion: (version: number) => void
  markInFlight: (version: number) => void
  revertInFlight: (version: number) => void
  resetDirtyState: () => void
  cancelDebounce: () => void
  flushKeepalive: () => void
  persistNow: (
    draftOverride?: CheckoutDraft,
    canCommit?: () => boolean,
    options?: SaveCheckoutDraftOptions,
    targetOverride?: UnifiedDraftTarget | null
  ) => Promise<boolean>
  clear: (scope?: { kind: CheckoutDraftKind; target: string }) => void
}

export interface UnifiedCheckoutFlowState<TMethod extends string> {
  selectedMethod: TMethod | null
  setSelectedMethod: (
    next: TMethod | null | ((prev: TMethod | null) => TMethod | null)
  ) => void
  selectMethod: (next: TMethod, options?: { userInitiated?: boolean }) => void
  isSubmitting: boolean
  submittingRef: { current: boolean }
  setIsSubmitting: (next: boolean) => void
  beginSubmit: () => boolean
  endSubmit: () => void
  errorMessage: string | null
  setErrorMessage: (next: string | null) => void
  clearError: () => void
  isPaidSuccess: boolean
  setIsPaidSuccess: (next: boolean) => void
  applePaySupported: boolean
  unlockOnGatewayReturn: () => void
  draft: UnifiedDraftController
}

export function createUseUnifiedCheckoutFlow(hooks: ReactHookSubset) {
  return function useUnifiedCheckoutFlowImpl<TMethod extends string = string>(
    options: UseUnifiedCheckoutFlowOptions<TMethod>
  ): UnifiedCheckoutFlowState<TMethod> {
    const [selectedMethod, setSelectedMethodRaw] = hooks.useState<TMethod | null>(
      options.initialMethod ?? null
    )
    const [isSubmitting, setIsSubmittingRaw] = hooks.useState(false)
    const [errorMessage, setErrorMessageRaw] = hooks.useState<string | null>(null)
    const [isPaidSuccess, setIsPaidSuccessRaw] = hooks.useState(false)
    const [applePaySupported, setApplePaySupportedRaw] = hooks.useState(false)

    const setSelectedMethodRawRef = hooks.useRef(setSelectedMethodRaw)
    setSelectedMethodRawRef.current = setSelectedMethodRaw
    const setIsSubmittingRawRef = hooks.useRef(setIsSubmittingRaw)
    setIsSubmittingRawRef.current = setIsSubmittingRaw
    const setErrorMessageRawRef = hooks.useRef(setErrorMessageRaw)
    setErrorMessageRawRef.current = setErrorMessageRaw
    const setIsPaidSuccessRawRef = hooks.useRef(setIsPaidSuccessRaw)
    setIsPaidSuccessRawRef.current = setIsPaidSuccessRaw
    const setApplePaySupportedRawRef = hooks.useRef(setApplePaySupportedRaw)
    setApplePaySupportedRawRef.current = setApplePaySupportedRaw

    const setSelectedMethod = hooks.useCallback(
      (next: TMethod | null | ((prev: TMethod | null) => TMethod | null)) => {
        setSelectedMethodRawRef.current(next)
      },
      []
    )
    const setErrorMessage = hooks.useCallback((next: string | null) => {
      setErrorMessageRawRef.current(next)
    }, [])

    const submittingRef = hooks.useRef(false)
    const paidSuccessRef = hooks.useRef(false)
    const mountedRef = hooks.useRef(true)
    const debounceTimerRef = hooks.useRef<ReturnType<typeof setTimeout> | null>(null)
    const editVersionRef = hooks.useRef(0)
    const inFlightVersionRef = hooks.useRef(0)
    const confirmedVersionRef = hooks.useRef(0)
    const leaveFlushedVersionRef = hooks.useRef(0)

    const optionsRef = hooks.useRef(options)
    optionsRef.current = options

    const draftApi = options.draftApi
    const saveDraftFn = draftApi?.save ?? saveCheckoutDraft
    const saveKeepaliveFn = draftApi?.saveKeepalive ?? saveCheckoutDraftKeepalive
    const restoreDraftFn = draftApi?.restore ?? restoreCheckoutDraft
    const clearDraftFn = draftApi?.clear ?? clearCheckoutDraft
    const subscribeGenFn = draftApi?.subscribeGenChanged ?? subscribeDraftGenChanged

    hooks.useEffect(() => {
      mountedRef.current = true
      setApplePaySupportedRawRef.current(detectApplePaySupport())
      return () => {
        mountedRef.current = false
        if (debounceTimerRef.current !== null) {
          clearTimeout(debounceTimerRef.current)
          debounceTimerRef.current = null
        }
      }
    }, [])

    const setIsSubmitting = hooks.useCallback((next: boolean) => {
      submittingRef.current = next
      setIsSubmittingRawRef.current(next)
    }, [])

    const setIsPaidSuccess = hooks.useCallback((next: boolean) => {
      paidSuccessRef.current = next
      setIsPaidSuccessRawRef.current(next)
    }, [])

    const beginSubmit = hooks.useCallback(() => {
      if (submittingRef.current || paidSuccessRef.current) return false
      submittingRef.current = true
      setIsSubmittingRawRef.current(true)
      setErrorMessageRawRef.current(null)
      return true
    }, [])

    const endSubmit = hooks.useCallback(() => {
      submittingRef.current = false
      setIsSubmittingRawRef.current(false)
    }, [])

    const clearError = hooks.useCallback(() => {
      setErrorMessageRawRef.current(null)
    }, [])

    const unlockOnGatewayReturn = hooks.useCallback(() => {
      if (paidSuccessRef.current) return
      submittingRef.current = false
      setIsSubmittingRawRef.current(false)
    }, [])

    const cancelDebounce = hooks.useCallback(() => {
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
    }, [])

    const markEdited = hooks.useCallback(() => {
      editVersionRef.current += 1
      return editVersionRef.current
    }, [])

    const hasUnconfirmedEdits = hooks.useCallback(
      () => editVersionRef.current > confirmedVersionRef.current,
      []
    )

    const hasUnsentEdits = hooks.useCallback(
      () =>
        editVersionRef.current >
        Math.max(confirmedVersionRef.current, inFlightVersionRef.current),
      []
    )

    const confirmVersion = hooks.useCallback((version: number) => {
      if (version > confirmedVersionRef.current) {
        confirmedVersionRef.current = version
      }
    }, [])

    const markInFlight = hooks.useCallback((version: number) => {
      inFlightVersionRef.current = Math.max(inFlightVersionRef.current, version)
    }, [])

    const revertInFlight = hooks.useCallback((version: number) => {
      if (inFlightVersionRef.current === version) {
        inFlightVersionRef.current = confirmedVersionRef.current
      }
    }, [])

    const resetDirtyState = hooks.useCallback(() => {
      editVersionRef.current = 0
      inFlightVersionRef.current = 0
      confirmedVersionRef.current = 0
      leaveFlushedVersionRef.current = 0
    }, [])

    const selectMethod = hooks.useCallback(
      (next: TMethod, opts?: { userInitiated?: boolean }) => {
        if (paidSuccessRef.current) return
        if (opts?.userInitiated !== false) {
          markEdited()
        }
        setSelectedMethodRawRef.current(next)
        setErrorMessageRawRef.current(null)
      },
      [markEdited]
    )

    const checkCommit = hooks.useCallback(
      (target: UnifiedDraftTarget, startEpoch: number) => {
        const opts = optionsRef.current
        if (!mountedRef.current || !opts.canPersistDraft()) return false
        if (opts.canCommitDraft) {
          return opts.canCommitDraft(target, startEpoch)
        }
        const current = opts.resolveDraftTarget()
        return Boolean(
          current && current.kind === target.kind && current.target === target.target
        )
      },
      []
    )

    const flushKeepalive = hooks.useCallback(() => {
      const opts = optionsRef.current
      if (opts.disabled || !opts.canPersistDraft() || !hasUnconfirmedEdits()) {
        return
      }
      const target = opts.resolveDraftTarget()
      if (!target || !target.target) return
      const currentVersion = editVersionRef.current
      if (currentVersion <= leaveFlushedVersionRef.current) return
      leaveFlushedVersionRef.current = currentVersion
      const startEpoch = opts.getEpoch?.() ?? 0
      cancelDebounce()
      saveKeepaliveFn?.(
        target.kind,
        target.target,
        opts.getDraftSnapshot(),
        () => checkCommit(target, startEpoch)
      )
    }, [cancelDebounce, checkCommit, hasUnconfirmedEdits, saveKeepaliveFn])

    const persistNow = hooks.useCallback(
      async (
        draftOverride?: CheckoutDraft,
        canCommit?: () => boolean,
        saveOptions?: SaveCheckoutDraftOptions,
        targetOverride?: UnifiedDraftTarget | null
      ): Promise<boolean> => {
        const opts = optionsRef.current
        const target =
          targetOverride !== undefined ? targetOverride : opts.resolveDraftTarget()
        if (!target || !target.target) return false
        cancelDebounce()
        const startEpoch = opts.getEpoch?.() ?? 0
        const commitGuard = canCommit ?? (() => checkCommit(target, startEpoch))
        const saveVersion = editVersionRef.current
        const saved = await saveDraftFn?.(
          target.kind,
          target.target,
          draftOverride ?? opts.getDraftSnapshot(),
          commitGuard,
          saveOptions
        )
        if (saved && commitGuard()) {
          confirmVersion(saveVersion)
        }
        return Boolean(saved)
      },
      [cancelDebounce, checkCommit, confirmVersion, saveDraftFn]
    )

    const clear = hooks.useCallback(
      (scope?: { kind: CheckoutDraftKind; target: string }) => {
        cancelDebounce()
        resetDirtyState()
        clearDraftFn?.(scope)
      },
      [cancelDebounce, clearDraftFn, resetDirtyState]
    )

    // Debounced encrypted HttpOnly Cookie persistence on real user edits.
    const debounceMs = options.debounceMs ?? 220
    const watchDeps = options.draftWatchDeps ?? []
    hooks.useEffect(() => {
      const opts = optionsRef.current
      if (opts.disabled || !opts.canPersistDraft() || !hasUnsentEdits()) {
        return
      }
      const target = opts.resolveDraftTarget()
      if (!target || !target.target) return
      const startEpoch = opts.getEpoch?.() ?? 0
      cancelDebounce()
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null
        if (!hasUnsentEdits() || !checkCommit(target, startEpoch)) {
          return
        }
        const saveVersion = editVersionRef.current
        markInFlight(saveVersion)
        void saveDraftFn?.(
          target.kind,
          target.target,
          optionsRef.current.getDraftSnapshot(),
          () => checkCommit(target, startEpoch)
        ).then((ok) => {
          if (ok && checkCommit(target, startEpoch)) {
            confirmVersion(saveVersion)
          } else {
            revertInFlight(saveVersion)
          }
        })
      }, debounceMs)
      return () => cancelDebounce()
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
      options.disabled,
      debounceMs,
      cancelDebounce,
      checkCommit,
      confirmVersion,
      hasUnsentEdits,
      markInFlight,
      revertInFlight,
      saveDraftFn,
      ...watchDeps,
    ])

    // Deduplicated keepalive flush on pagehide / visibilitychange(hidden).
    hooks.useEffect(() => {
      if (options.disabled || typeof window === 'undefined' || typeof document === 'undefined') {
        return
      }
      const onVisibility = () => {
        if (document.visibilityState === 'hidden') {
          flushKeepalive()
        } else if (document.visibilityState === 'visible') {
          leaveFlushedVersionRef.current = 0
        }
      }
      window.addEventListener('pagehide', flushKeepalive)
      document.addEventListener('visibilitychange', onVisibility)
      return () => {
        if (typeof window !== 'undefined') window.removeEventListener('pagehide', flushKeepalive)
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      }
    }, [options.disabled, flushKeepalive])

    // BFCache pageshow recovery: unlock stale submit locks immediately and
    // either flush unconfirmed edits or restore saved draft if untouched.
    hooks.useEffect(() => {
      if (options.disabled || typeof window === 'undefined') return
      const onPageShow = (event: PageTransitionEvent) => {
        if (!event.persisted) return
        unlockOnGatewayReturn()
        const opts = optionsRef.current
        const handled = opts.onPageShowPersisted?.()
        if (handled === true) return
        if (!opts.canPersistDraft()) return
        const target = opts.resolveDraftTarget()
        if (!target || !target.target) return
        const startEpoch = opts.getEpoch?.() ?? 0
        if (hasUnconfirmedEdits()) {
          cancelDebounce()
          saveKeepaliveFn?.(
            target.kind,
            target.target,
            opts.getDraftSnapshot(),
            () => checkCommit(target, startEpoch)
          )
        } else if (opts.canRestoreOnPageShow?.()) {
          void restoreDraftFn?.(target.kind, target.target)?.then((restored) => {
            if (!restored || !checkCommit(target, startEpoch)) return
            if (!optionsRef.current.canRestoreOnPageShow?.()) return
            optionsRef.current.onRestoreDraft?.(restored, target)
          })
        }
      }
      window.addEventListener('pageshow', onPageShow)
      return () => {
        if (typeof window !== 'undefined') window.removeEventListener('pageshow', onPageShow)
      }
    }, [
      options.disabled,
      cancelDebounce,
      checkCommit,
      hasUnconfirmedEdits,
      restoreDraftFn,
      saveKeepaliveFn,
      unlockOnGatewayReturn,
    ])

    // Cross-tab account switch / logout / draft-generation reset listener.
    hooks.useEffect(() => {
      const onReset = optionsRef.current.onSessionReset
      if (!onReset) return
      const handleReset = () => {
        cancelDebounce()
        resetDirtyState()
        unlockOnGatewayReturn()
        optionsRef.current.onSessionReset?.()
      }
      const unsubSession = optionsRef.current.subscribeSessionChange?.(handleReset)
      const unsubGen = subscribeGenFn?.(handleReset)
      return () => {
        unsubSession?.()
        unsubGen?.()
      }
    }, [cancelDebounce, resetDirtyState, subscribeGenFn, unlockOnGatewayReturn])

    const draftControllerRef = hooks.useRef<UnifiedDraftController | null>(null)
    if (!draftControllerRef.current) {
      draftControllerRef.current = {
        editVersionRef,
        inFlightVersionRef,
        confirmedVersionRef,
        leaveFlushedVersionRef,
        markEdited,
        hasUnconfirmedEdits,
        hasUnsentEdits,
        confirmVersion,
        markInFlight,
        revertInFlight,
        resetDirtyState,
        cancelDebounce,
        flushKeepalive,
        persistNow,
        clear,
      }
    } else {
      draftControllerRef.current.flushKeepalive = flushKeepalive
      draftControllerRef.current.persistNow = persistNow
      draftControllerRef.current.clear = clear
    }

    return {
      selectedMethod,
      setSelectedMethod,
      selectMethod,
      isSubmitting,
      submittingRef,
      setIsSubmitting,
      beginSubmit,
      endSubmit,
      errorMessage,
      setErrorMessage,
      clearError,
      isPaidSuccess,
      setIsPaidSuccess,
      applePaySupported,
      unlockOnGatewayReturn,
      draft: draftControllerRef.current,
    }
  }
}

export const useUnifiedCheckoutFlow = createUseUnifiedCheckoutFlow({
  useState,
  useCallback,
  useRef,
  useEffect,
})

export interface AccountSessionLike {
  authenticated: boolean
  customer?: { email?: string | null } | null
}

export function createUseAccountEmailPrefill(hooks: ReactHookSubset) {
  return function useAccountEmailPrefillImpl(options: {
    scope: string | null
    fetchSession: () => Promise<AccountSessionLike>
    canApply: () => boolean
    acceptEmail?: (email: string) => boolean
    onResolvedEmail?: (email: string | null) => void
    onPrefill: (email: string) => void
  }) {
    const prefilledScopeRef = hooks.useRef<string | null>(null)
    const mountedRef = hooks.useRef(true)
    const optionsRef = hooks.useRef(options)
    optionsRef.current = options

    hooks.useEffect(() => {
      mountedRef.current = true
      return () => {
        mountedRef.current = false
      }
    }, [])

    hooks.useEffect(() => {
      const scope = options.scope
      if (!scope) {
        prefilledScopeRef.current = null
        return
      }
      if (prefilledScopeRef.current === scope) return
      prefilledScopeRef.current = scope
      let cancelled = false
      const currentScope = scope

      void optionsRef.current
        .fetchSession()
        .then((session) => {
          if (
            cancelled ||
            !mountedRef.current ||
            prefilledScopeRef.current !== currentScope
          ) {
            return
          }
          const accountEmail =
            session.authenticated && session.customer?.email
              ? session.customer.email.trim()
              : ''
          optionsRef.current.onResolvedEmail?.(accountEmail || null)
          if (!accountEmail) return
          if (!optionsRef.current.canApply()) return
          if (
            optionsRef.current.acceptEmail &&
            !optionsRef.current.acceptEmail(accountEmail)
          ) {
            return
          }
          optionsRef.current.onPrefill(accountEmail)
        })
        .catch(() => {
          // Non-blocking read-only prefill check.
        })

      return () => {
        cancelled = true
      }
    }, [options.scope])

    return {
      resetScope: hooks.useCallback(() => {
        prefilledScopeRef.current = null
      }, []),
    }
  }
}

export const useAccountEmailPrefill = createUseAccountEmailPrefill({
  useState,
  useCallback,
  useRef,
  useEffect,
})
