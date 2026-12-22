'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  computeVisibleErrors,
  createInitialValidationState,
  cycleNextErrorFieldId,
  isSubmitTriggerTarget,
  reduceValidationState,
  scrollAndFocusField,
  type ValidationInteractionState,
  type ValidationIssue,
} from '../../lib/checkout-validation.ts'

interface ReactHookSubset {
  useState: typeof useState
  useCallback: typeof useCallback
  useMemo: typeof useMemo
  useRef: typeof useRef
  useEffect: typeof useEffect
}

export interface CheckoutValidationController {
  hasSubmitted: boolean
  visibleErrors: Record<string, string>
  visibleIssues: ValidationIssue[]
  allIssues: ValidationIssue[]
  showSummary: boolean
  markChanged: (id: string, stillInvalid?: boolean) => void
  markBlurred: (id: string, value: string) => void
  validateOnSubmit: (errors?: Record<string, string | null | undefined>) => { ok: boolean; issues: ValidationIssue[] }
  clearFields: (ids: string[]) => void
  reset: () => void
  jumpToFirst: () => void
  jumpToNext: () => void
}

export function createUseCheckoutValidation(hooks: ReactHookSubset) {
  return function useCheckoutValidationImpl(
    rawErrors: Record<string, string | null | undefined>,
    orderedIds: readonly string[]
  ): CheckoutValidationController {
    const [state, setState] = hooks.useState<ValidationInteractionState>(
      createInitialValidationState
    )
    const rawErrorsRef = hooks.useRef(rawErrors)
    rawErrorsRef.current = rawErrors
    const orderedIdsRef = hooks.useRef(orderedIds)
    orderedIdsRef.current = orderedIds
    const lastFocusedErrorIdRef = hooks.useRef<string | null>(null)

    const { visibleErrors, visibleIssues, allIssues } = hooks.useMemo(
      () => computeVisibleErrors(state, rawErrors, orderedIds),
      [state, rawErrors, orderedIds]
    )

    // WebKit often blurs an input with a null relatedTarget when a button is
    // tapped. Capture the actual down target before blur can move the button.
    // Keyboard Tab still validates the field, even when focus moves to Pay.
    const pressingSubmit = hooks.useRef(false)
    hooks.useEffect(() => {
      if (typeof document === 'undefined') return
      const down = (event: Event) => {
        pressingSubmit.current = isSubmitTriggerTarget(event.target)
      }
      const clear = () => { pressingSubmit.current = false }
      const starts = ['pointerdown', 'mousedown']
      const ends = ['pointerup', 'pointercancel', 'mouseup', 'click', 'keydown']
      for (const event of starts) document.addEventListener(event, down, true)
      for (const event of ends) document.addEventListener(event, clear, true)
      return () => {
        for (const event of starts) document.removeEventListener(event, down, true)
        for (const event of ends) document.removeEventListener(event, clear, true)
      }
    }, [])

    const markChanged = hooks.useCallback(
      (id: string, stillInvalid?: boolean) => {
        lastFocusedErrorIdRef.current = id
        setState((prev) =>
          reduceValidationState(prev, { type: 'change', id, stillInvalid })
        )
      },
      []
    )

    const markBlurred = hooks.useCallback((id: string, value: string) => {
      if (pressingSubmit.current) return
      const hasError = Boolean(rawErrorsRef.current[id])
      if (hasError) lastFocusedErrorIdRef.current = id
      setState((prev) =>
        reduceValidationState(prev, { type: 'blur', id, value, hasError })
      )
    }, [])

    const validateOnSubmit = hooks.useCallback((currentErrors = rawErrorsRef.current) => {
      const currentOrdered = orderedIdsRef.current
      const issues: ValidationIssue[] = []
      for (const id of currentOrdered) {
        const msg = currentErrors[id]
        if (msg) issues.push({ id, message: msg })
      }
      setState((prev) =>
        reduceValidationState(prev, {
          type: 'submit',
          errorIds: issues.map((item) => item.id),
        })
      )
      if (issues.length > 0) {
        const firstId = issues[0].id
        lastFocusedErrorIdRef.current = firstId
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            scrollAndFocusField(firstId)
          })
        } else {
          scrollAndFocusField(firstId)
        }
        return { ok: false, issues }
      }
      lastFocusedErrorIdRef.current = null
      return { ok: true, issues: [] }
    }, [])

    const clearFields = hooks.useCallback((ids: string[]) => {
      if (ids.length === 0) return
      setState((prev) =>
        reduceValidationState(prev, { type: 'clear_ids', ids })
      )
    }, [])

    const reset = hooks.useCallback(() => {
      lastFocusedErrorIdRef.current = null
      setState(createInitialValidationState())
    }, [])

    const jumpToFirst = hooks.useCallback(() => {
      const firstId = visibleIssues[0]?.id ?? allIssues[0]?.id ?? null
      lastFocusedErrorIdRef.current = firstId
      scrollAndFocusField(firstId)
    }, [visibleIssues, allIssues])

    const jumpToNext = hooks.useCallback(() => {
      const list = visibleIssues.length > 0 ? visibleIssues : allIssues
      const activeId =
        typeof document !== 'undefined' ? document.activeElement?.id : null
      const anchorId =
        activeId && list.some((item) => item.id === activeId)
          ? activeId
          : lastFocusedErrorIdRef.current
      const nextId = cycleNextErrorFieldId(list, anchorId)
      lastFocusedErrorIdRef.current = nextId
      scrollAndFocusField(nextId)
    }, [visibleIssues, allIssues])

    return {
      hasSubmitted: state.hasSubmitted,
      visibleErrors,
      visibleIssues,
      allIssues,
      showSummary: state.hasSubmitted && visibleIssues.length > 0,
      markChanged,
      markBlurred,
      validateOnSubmit,
      clearFields,
      reset,
      jumpToFirst,
      jumpToNext,
    }
  }
}

export const useCheckoutValidation = createUseCheckoutValidation({
  useState,
  useCallback,
  useMemo,
  useRef,
  useEffect,
})
