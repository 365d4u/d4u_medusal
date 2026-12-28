'use client'

import * as React from 'react'
import { Check, Loader2, Pencil, Plus, Sparkles, X } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import {
  buildOptionComboboxDropdown,
  getPendingOptionRenames,
  tryAddOptionPill,
  tryBackspaceOptionPills,
  tryRemoveOptionPill,
  tryRenameOptionPill,
  type OptionComboboxDropdownItem,
  type OptionPillItem,
  type ProductOptionValueSuggestion,
} from '@/lib/product-option-combobox'

interface OptionValuesComboboxProps {
  mode: 'create' | 'edit'
  pills: OptionPillItem[]
  onPillsChange: (next: OptionPillItem[]) => void
  suggestions: ProductOptionValueSuggestion[]
  suggestionsLoading?: boolean
  disabled?: boolean
  optionTitle?: string
}

export function OptionValuesCombobox({
  mode,
  pills,
  onPillsChange,
  suggestions,
  suggestionsLoading = false,
  disabled = false,
  optionTitle = '',
}: OptionValuesComboboxProps) {
  const { t } = useAdminI18n()

  const [inputValue, setInputValue] = React.useState('')
  const [dropdownOpen, setDropdownOpen] = React.useState(false)
  const [activeIndex, setActiveIndex] = React.useState(0)

  // Inline pill rename state
  const [editingPillId, setEditingPillId] = React.useState<string | null>(null)
  const [editDraft, setEditDraft] = React.useState('')

  // Duplicate flash & subtle inline guidance
  const [flashPillId, setFlashPillId] = React.useState<string | null>(null)
  const [noticeText, setNoticeText] = React.useState<string | null>(null)

  const containerRef = React.useRef<HTMLDivElement | null>(null)
  const mainInputRef = React.useRef<HTMLInputElement | null>(null)
  const inlineInputRef = React.useRef<HTMLInputElement | null>(null)
  const flashTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const suppressBlurCommitRef = React.useRef(false)

  React.useEffect(() => {
    return () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
    }
  }, [])

  // Close dropdown on outside click
  React.useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    return () => document.removeEventListener('mousedown', handlePointerDown)
  }, [])

  // Auto-focus inline rename input when entering pill edit mode
  React.useEffect(() => {
    if (editingPillId && inlineInputRef.current) {
      inlineInputRef.current.focus()
      inlineInputRef.current.select()
    }
  }, [editingPillId])

  const triggerPillFlash = React.useCallback((pillId: string, message: string) => {
    setFlashPillId(pillId)
    setNoticeText(message)
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
    flashTimerRef.current = setTimeout(() => {
      setFlashPillId(null)
    }, 1500)
  }, [])

  const activeQuery = editingPillId ? editDraft : inputValue

  const dropdownModel = React.useMemo(
    () =>
      buildOptionComboboxDropdown({
        query: activeQuery,
        pills,
        suggestions,
        excludePillId: editingPillId,
      }),
    [activeQuery, pills, suggestions, editingPillId]
  )

  React.useEffect(() => {
    setActiveIndex(0)
  }, [activeQuery, editingPillId, dropdownModel.items.length])

  const pendingRenames = React.useMemo(() => getPendingOptionRenames(pills), [pills])
  const totalSyncVariantCount = React.useMemo(
    () => pendingRenames.reduce((sum, item) => sum + item.variantCount, 0),
    [pendingRenames]
  )

  const commitAddValue = React.useCallback(
    (rawValue: string) => {
      const res = tryAddOptionPill(pills, rawValue)
      if (!res.ok) {
        if (res.reason === 'duplicate') {
          triggerPillFlash(
            res.existingPill.id,
            t(
              `「${res.existingPill.value}」已在当前规格中，已为您高亮定位`,
              `"${res.existingPill.value}" is already in this option`
            )
          )
        } else if (res.reason === 'invalid') {
          setNoticeText(
            t(
              '选项值无效，请包含字母、数字或中文字符',
              'Enter a valid value containing letters, digits, or CJK characters'
            )
          )
        }
        return false
      }
      onPillsChange(res.pills)
      setInputValue('')
      setNoticeText(null)
      setActiveIndex(0)
      setDropdownOpen(false)
      mainInputRef.current?.focus()
      return true
    },
    [pills, onPillsChange, triggerPillFlash, t]
  )

  const startInlineRename = (pill: OptionPillItem) => {
    if (disabled) return
    setEditingPillId(pill.id)
    setEditDraft(pill.value)
    setDropdownOpen(true)
    setNoticeText(null)
  }

  const cancelInlineRename = React.useCallback(() => {
    suppressBlurCommitRef.current = true
    setEditingPillId(null)
    setEditDraft('')
    setDropdownOpen(false)
    setTimeout(() => {
      suppressBlurCommitRef.current = false
      mainInputRef.current?.focus()
    }, 0)
  }, [])

  const commitInlineRename = React.useCallback(
    (rawNextValue: string) => {
      if (!editingPillId) return false
      const trimmed = rawNextValue.trim()
      if (!trimmed) {
        cancelInlineRename()
        return false
      }
      const res = tryRenameOptionPill(pills, editingPillId, trimmed)
      if (!res.ok) {
        if (res.reason === 'duplicate') {
          triggerPillFlash(
            res.existingPill.id,
            t(
              `「${res.existingPill.value}」已在当前规格中，禁止重命名为重复值`,
              `"${res.existingPill.value}" already exists in this option`
            )
          )
        } else if (res.reason === 'invalid') {
          setNoticeText(
            t(
              '选项值无效，请包含字母、数字或中文字符',
              'Enter a valid value containing letters, digits, or CJK characters'
            )
          )
        }
        return false
      }
      suppressBlurCommitRef.current = true
      onPillsChange(res.pills)
      setEditingPillId(null)
      setEditDraft('')
      setNoticeText(null)
      setDropdownOpen(false)
      setTimeout(() => {
        suppressBlurCommitRef.current = false
        mainInputRef.current?.focus()
      }, 0)
      return true
    },
    [editingPillId, pills, onPillsChange, cancelInlineRename, triggerPillFlash, t]
  )

  const handleSelectDropdownItem = React.useCallback(
    (item: OptionComboboxDropdownItem) => {
      if (item.alreadySelected) {
        const targetId = item.existingPillId
        if (targetId) {
          triggerPillFlash(
            targetId,
            t(
              `「${item.value}」已在当前规格中，已为您高亮定位`,
              `"${item.value}" is already in this option`
            )
          )
        }
        if (!editingPillId) {
          setInputValue('')
          setDropdownOpen(false)
        }
        return
      }

      if (editingPillId) {
        commitInlineRename(item.value)
      } else {
        commitAddValue(item.value)
      }
    },
    [editingPillId, commitInlineRename, commitAddValue, triggerPillFlash, t]
  )

  const handleRemovePill = (pill: OptionPillItem) => {
    if (disabled) return
    const res = tryRemoveOptionPill(pills, pill.id)
    if (!res.ok) {
      if (res.reason === 'in_use') {
        triggerPillFlash(
          pill.id,
          t(
            `仍有 ${pill.variantCount} 个变体在使用「${pill.value}」，无法删除，可直接点击胶囊重命名`,
            `${pill.variantCount} variant(s) still use "${pill.value}". Click the pill text to rename instead.`
          )
        )
      }
      return
    }
    onPillsChange(res.pills)
    setNoticeText(null)
  }

  const handleMainInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setDropdownOpen(true)
      if (dropdownModel.items.length > 0) {
        setActiveIndex(prev => (prev + 1) % dropdownModel.items.length)
      }
      return
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setDropdownOpen(true)
      if (dropdownModel.items.length > 0) {
        setActiveIndex(prev => (prev - 1 + dropdownModel.items.length) % dropdownModel.items.length)
      }
      return
    }

    if (e.key === 'Escape') {
      if (dropdownOpen) {
        e.preventDefault()
        e.stopPropagation()
        setDropdownOpen(false)
      }
      return
    }

    if (e.key === 'Backspace' && inputValue === '') {
      if (pills.length === 0) return
      e.preventDefault()
      const res = tryBackspaceOptionPills(pills)
      if (res.ok) {
        onPillsChange(res.pills)
        setNoticeText(null)
      } else if (res.reason === 'in_use') {
        triggerPillFlash(
          res.pill.id,
          t(
            `仍有 ${res.pill.variantCount} 个变体在使用「${res.pill.value}」，已阻止退格误删`,
            `${res.pill.variantCount} variant(s) still use "${res.pill.value}"; Backspace delete blocked`
          )
        )
      }
      return
    }

    if (e.key === 'Enter') {
      e.preventDefault()
      const trimmed = inputValue.trim()
      if (!trimmed && !dropdownOpen) return

      if (dropdownOpen && dropdownModel.items.length > 0) {
        const selected = dropdownModel.items[Math.min(activeIndex, dropdownModel.items.length - 1)]
        if (selected) {
          handleSelectDropdownItem(selected)
          return
        }
      }

      if (trimmed) {
        if (dropdownModel.matchedSelectedPill) {
          triggerPillFlash(
            dropdownModel.matchedSelectedPill.id,
            t(
              `「${dropdownModel.matchedSelectedPill.value}」已在当前规格中，已为您高亮定位`,
              `"${dropdownModel.matchedSelectedPill.value}" is already in this option`
            )
          )
          setInputValue('')
          return
        }
        if (dropdownModel.exactStoreMatch) {
          commitAddValue(dropdownModel.exactStoreMatch.canonical)
          return
        }
        commitAddValue(trimmed)
      }
    }
  }

  const handleInlineInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setDropdownOpen(true)
      if (dropdownModel.items.length > 0) {
        setActiveIndex(prev => (prev + 1) % dropdownModel.items.length)
      }
      return
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setDropdownOpen(true)
      if (dropdownModel.items.length > 0) {
        setActiveIndex(prev => (prev - 1 + dropdownModel.items.length) % dropdownModel.items.length)
      }
      return
    }

    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      cancelInlineRename()
      return
    }

    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      if (dropdownOpen && dropdownModel.items.length > 0) {
        const selected = dropdownModel.items[Math.min(activeIndex, dropdownModel.items.length - 1)]
        if (selected) {
          handleSelectDropdownItem(selected)
          return
        }
      }
      commitInlineRename(editDraft)
    }
  }

  const handleReuseSimilar = (canonical: string) => {
    if (editingPillId) {
      commitInlineRename(canonical)
    } else {
      commitAddValue(canonical)
    }
  }

  const showDropdown =
    dropdownOpen &&
    !disabled &&
    (suggestionsLoading ||
      dropdownModel.similarSuggestions.length > 0 ||
      dropdownModel.items.length > 0 ||
      activeQuery.trim().length > 0)

  return (
    <div ref={containerRef} className="relative space-y-2" data-testid="option-values-combobox">
      {/* Single Solid Luxury Multi-Select Pill Container */}
      <div
        onClick={() => {
          if (!disabled && !editingPillId) {
            mainInputRef.current?.focus()
            setDropdownOpen(true)
          }
        }}
        className={`flex min-h-[44px] flex-wrap items-center gap-1.5 rounded-lg border bg-white px-2.5 py-2 transition-colors dark:bg-zinc-950 ${
          disabled
            ? 'cursor-not-allowed border-stone-200 bg-stone-50 opacity-70 dark:border-zinc-800 dark:bg-zinc-900'
            : 'cursor-text border-stone-300 focus-within:border-[#0b0b0b] dark:border-zinc-700 dark:focus-within:border-zinc-200'
        }`}
        data-testid="option-combobox-container"
      >
        {pills.map(pill => {
          const isEditingThis = editingPillId === pill.id
          const isRenamed = pill.originalValue !== null && pill.originalValue !== pill.value
          const isFlashing = flashPillId === pill.id
          const isInUse = pill.variantCount > 0
          const lockedTooltip = t(
            `仍有 ${pill.variantCount} 个变体在用，请先修改或删除对应变体，或直接点击文字重命名`,
            `${pill.variantCount} variant(s) still use this value. Update/delete those variants first, or click the text to rename.`
          )

          if (isEditingThis) {
            return (
              <div
                key={pill.id}
                className="inline-flex items-center gap-1 rounded-full border border-[#0b0b0b] bg-white px-2.5 py-0.5 text-xs text-[#0b0b0b] dark:border-zinc-100 dark:bg-zinc-900 dark:text-zinc-50"
                data-testid="option-pill-inline-editor"
              >
                <input
                  ref={inlineInputRef}
                  type="text"
                  value={editDraft}
                  onChange={e => {
                    setEditDraft(e.target.value)
                    setDropdownOpen(true)
                  }}
                  onKeyDown={handleInlineInputKeyDown}
                  onBlur={() => {
                    if (suppressBlurCommitRef.current) return
                    const res = tryRenameOptionPill(pills, pill.id, editDraft)
                    if (res.ok) {
                      onPillsChange(res.pills)
                      setEditingPillId(null)
                      setEditDraft('')
                      setDropdownOpen(false)
                    } else if (res.reason === 'duplicate') {
                      triggerPillFlash(
                        res.existingPill.id,
                        t(
                          `「${res.existingPill.value}」已在当前规格中，已还原原值`,
                          `"${res.existingPill.value}" already exists; reverted rename`
                        )
                      )
                      setEditingPillId(null)
                      setEditDraft('')
                      setDropdownOpen(false)
                    } else {
                      setEditingPillId(null)
                      setEditDraft('')
                      setDropdownOpen(false)
                    }
                  }}
                  className="w-32 min-w-[72px] bg-transparent text-xs font-medium outline-none"
                  aria-label={t('重命名选项值', 'Rename option value')}
                  data-testid="option-pill-inline-input"
                />
                <button
                  type="button"
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => commitInlineRename(editDraft)}
                  className="rounded-full p-0.5 text-stone-600 hover:bg-stone-100 hover:text-[#0b0b0b] dark:text-zinc-300 dark:hover:bg-zinc-800"
                  title={t('确认重命名 (Enter)', 'Confirm rename (Enter)')}
                  data-testid="option-pill-inline-confirm"
                >
                  <Check className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onMouseDown={e => e.preventDefault()}
                  onClick={cancelInlineRename}
                  className="rounded-full p-0.5 text-stone-500 hover:bg-stone-100 hover:text-[#0b0b0b] dark:text-zinc-400 dark:hover:bg-zinc-800"
                  title={t('取消 (Esc)', 'Cancel (Esc)')}
                  data-testid="option-pill-inline-cancel"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )
          }

          return (
            <span
              key={pill.id}
              data-testid={`option-pill-${pill.value}`}
              data-pill-value={pill.value}
              data-pill-original={pill.originalValue ?? ''}
              data-pill-usage={String(pill.variantCount)}
              data-duplicate-flash={isFlashing ? 'true' : 'false'}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-all ${
                isFlashing
                  ? 'border-[#0b0b0b] bg-stone-200 text-[#0b0b0b] ring-2 ring-[#0b0b0b]/80 dark:border-zinc-100 dark:bg-zinc-800 dark:text-zinc-50 dark:ring-zinc-200'
                  : isRenamed
                    ? 'border-[#0b0b0b] bg-[#0b0b0b] text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-[#0b0b0b]'
                    : 'border-stone-200 bg-stone-100 text-[#0b0b0b] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100'
              }`}
            >
              <button
                type="button"
                disabled={disabled}
                onClick={e => {
                  e.stopPropagation()
                  startInlineRename(pill)
                }}
                className="inline-flex items-center gap-1 text-left font-medium hover:underline focus:outline-none cursor-pointer disabled:cursor-not-allowed"
                title={t('点击原地重命名', 'Click to rename in place')}
                data-testid={`option-pill-edit-${pill.value}`}
              >
                <span>{pill.value}</span>
                {mode === 'edit' && pill.originalValue !== null && (
                  <span
                    className={`tabular-nums text-[11px] font-normal ${
                      isRenamed
                        ? 'text-stone-300 dark:text-zinc-600'
                        : 'text-stone-500 dark:text-zinc-400'
                    }`}
                    data-testid={`option-pill-usage-${pill.value}`}
                  >
                    · {pill.variantCount}
                  </span>
                )}
                <Pencil
                  className={`h-2.5 w-2.5 ${
                    isRenamed
                      ? 'text-stone-300 dark:text-zinc-600'
                      : 'text-stone-400 dark:text-zinc-500'
                  }`}
                />
              </button>

              {isRenamed && (
                <span
                  className="rounded-full bg-white/15 px-1.5 py-0.5 text-[10px] font-normal tabular-nums dark:bg-black/10"
                  data-testid={`option-pill-rename-badge-${pill.value}`}
                >
                  {pill.variantCount > 0
                    ? t(`将同步 ${pill.variantCount} 个变体`, `Syncs ${pill.variantCount} variants`)
                    : t('已改名', 'Renamed')}
                </span>
              )}

              {isInUse ? (
                <button
                  type="button"
                  disabled
                  aria-disabled="true"
                  title={lockedTooltip}
                  className={`ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full cursor-not-allowed ${
                    isRenamed
                      ? 'text-stone-500 dark:text-zinc-400'
                      : 'text-stone-300 dark:text-zinc-600'
                  }`}
                  data-testid={`option-pill-remove-locked-${pill.value}`}
                >
                  <X className="h-3 w-3" />
                  <span className="sr-only">{lockedTooltip}</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={e => {
                    e.stopPropagation()
                    handleRemovePill(pill)
                  }}
                  title={t('移除此选项值', 'Remove value')}
                  className={`ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full transition-colors cursor-pointer ${
                    isRenamed
                      ? 'text-stone-300 hover:bg-white/20 hover:text-white dark:text-zinc-600 dark:hover:bg-black/10 dark:hover:text-[#0b0b0b]'
                      : 'text-stone-500 hover:bg-stone-200 hover:text-[#0b0b0b] dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100'
                  }`}
                  data-testid={`option-pill-remove-${pill.value}`}
                >
                  <X className="h-3 w-3" />
                  <span className="sr-only">{t('移除此选项值', 'Remove value')}</span>
                </button>
              )}
            </span>
          )
        })}

        {/* Trailing search / quick-add input */}
        {!editingPillId && (
          <input
            ref={mainInputRef}
            type="text"
            value={inputValue}
            disabled={disabled}
            onFocus={() => {
              if (inputValue.trim().length > 0) {
                setDropdownOpen(true)
              }
            }}
            onChange={e => {
              setInputValue(e.target.value)
              setDropdownOpen(true)
              if (noticeText) setNoticeText(null)
            }}
            onKeyDown={handleMainInputKeyDown}
            placeholder={
              pills.length === 0
                ? t('搜索全店常用选项值，或输入新值按回车添加…', 'Search store values or type & press Enter…')
                : t('继续输入添加…', 'Add another value…')
            }
            className="min-w-[140px] flex-1 bg-transparent py-0.5 text-xs text-[#0b0b0b] placeholder:text-stone-400 outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
            aria-label={t('搜索或添加规格选项值', 'Search or add option values')}
            aria-expanded={showDropdown}
            role="combobox"
            aria-autocomplete="list"
            data-testid="option-combobox-input"
          />
        )}
      </div>

      {/* Real-time Solid Dropdown Popover */}
      {showDropdown && (
        <div
          role="listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-lg border border-stone-200 bg-white shadow-lg dark:border-zinc-800 dark:bg-zinc-950"
          data-testid="option-combobox-dropdown"
        >
          {/* Gentle Plural Similarity Reminder Banner (Never Hard-Blocks) */}
          {dropdownModel.similarSuggestions.length > 0 && (
            <div
              className="flex items-center justify-between gap-2 border-b border-stone-200 bg-stone-50 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900"
              data-testid="option-combobox-similar-hint"
            >
              <div className="flex items-center gap-1.5 min-w-0 text-stone-700 dark:text-zinc-300">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-stone-500" />
                <span className="truncate">
                  {t(
                    `全店常用：${dropdownModel.similarSuggestions[0].canonical}（${dropdownModel.similarSuggestions[0].count} 件商品在用，建议复用）`,
                    `Store standard: ${dropdownModel.similarSuggestions[0].canonical} (${dropdownModel.similarSuggestions[0].count} products, recommended)`
                  )}
                </span>
              </div>
              <button
                type="button"
                onMouseDown={e => e.preventDefault()}
                onClick={() => handleReuseSimilar(dropdownModel.similarSuggestions[0].canonical)}
                className="shrink-0 rounded border border-[#0b0b0b] bg-[#0b0b0b] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-stone-800 cursor-pointer dark:border-zinc-200 dark:bg-zinc-100 dark:text-[#0b0b0b]"
                data-testid="option-combobox-similar-reuse-btn"
              >
                {t('复用', 'Reuse')}
              </button>
            </div>
          )}

          {suggestionsLoading && dropdownModel.items.length === 0 ? (
            <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-stone-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>
                {t(
                  optionTitle.trim()
                    ? `正在检索全店「${optionTitle.trim()}」常用值…`
                    : '正在加载全店常用选项值…',
                  optionTitle.trim()
                    ? `Loading store values for "${optionTitle.trim()}"…`
                    : 'Loading store option values…'
                )}
              </span>
            </div>
          ) : dropdownModel.items.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-stone-500">
              {t('输入新选项值并按回车创建', 'Type a new option value and press Enter')}
            </div>
          ) : (
            <div className="py-1">
              {dropdownModel.items.map((item, idx) => {
                const isActive = idx === activeIndex
                if (item.kind === 'exact_store_match') {
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onMouseDown={e => e.preventDefault()}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => handleSelectDropdownItem(item)}
                      data-testid="option-combobox-item-exact-match"
                      className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#0b0b0b] text-white dark:bg-zinc-100 dark:text-[#0b0b0b]'
                          : 'bg-stone-50 text-[#0b0b0b] hover:bg-stone-100 dark:bg-zinc-900 dark:text-zinc-50 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="font-semibold truncate">{item.value}</span>
                        {item.isStandard && (
                          <span
                            data-testid={`option-combobox-standard-badge-${item.value}`}
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                              isActive
                                ? 'bg-white/20 text-white dark:bg-black/20 dark:text-[#0b0b0b]'
                                : 'bg-[#0b0b0b] text-white dark:bg-zinc-100 dark:text-[#0b0b0b]'
                            }`}
                          >
                            {t('标准', 'Standard')}
                          </span>
                        )}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] tabular-nums ${
                          isActive
                            ? 'bg-white/15 text-white dark:bg-black/15 dark:text-[#0b0b0b]'
                            : 'bg-stone-200 text-stone-800 dark:bg-zinc-800 dark:text-zinc-200'
                        }`}
                      >
                        {item.isStandard && item.count === 0
                          ? t('复用标准预设', 'Reuse preset standard')
                          : t(
                              `复用已有标准值（${item.count} 件商品在用）`,
                              `Reuse standard (${item.count} products)`
                            )}
                      </span>
                    </button>
                  )
                }

                if (item.kind === 'already_selected' || item.alreadySelected) {
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onMouseDown={e => e.preventDefault()}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => handleSelectDropdownItem(item)}
                      data-testid={`option-combobox-item-selected-${item.value}`}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-stone-100 text-stone-500 dark:bg-zinc-900 dark:text-zinc-400'
                          : 'text-stone-400 hover:bg-stone-50 dark:text-zinc-500 dark:hover:bg-zinc-900/60'
                      }`}
                    >
                      <span className="truncate line-through decoration-stone-300 dark:decoration-zinc-700">
                        {item.value}
                      </span>
                      <span className="shrink-0 rounded-full border border-stone-200 bg-stone-100 px-2 py-0.5 text-[11px] text-stone-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                        {t('已在当前规格中', 'Already in this option')}
                      </span>
                    </button>
                  )
                }

                if (item.kind === 'create_new') {
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onMouseDown={e => e.preventDefault()}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => handleSelectDropdownItem(item)}
                      data-testid="option-combobox-item-create"
                      className={`flex w-full items-center gap-2 border-t border-stone-200 px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer dark:border-zinc-800 ${
                        isActive
                          ? 'bg-[#0b0b0b] text-white dark:bg-zinc-100 dark:text-[#0b0b0b]'
                          : 'text-[#0b0b0b] hover:bg-stone-100 dark:text-zinc-100 dark:hover:bg-zinc-900'
                      }`}
                    >
                      <Plus className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">
                        {editingPillId
                          ? t(`改名为「${item.value}」`, `Rename to "${item.value}"`)
                          : t(`新建「${item.value}」`, `Create "${item.value}"`)}
                      </span>
                    </button>
                  )
                }

                // Normal store suggestion
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onMouseDown={e => e.preventDefault()}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => handleSelectDropdownItem(item)}
                    data-testid={`option-combobox-item-suggestion-${item.value}`}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-stone-100 text-[#0b0b0b] dark:bg-zinc-800 dark:text-zinc-50'
                        : 'text-[#0b0b0b] hover:bg-stone-50 dark:text-zinc-100 dark:hover:bg-zinc-900'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium">{item.value}</span>
                      {item.isStandard && (
                        <span
                          data-testid={`option-combobox-standard-badge-${item.value}`}
                          className="shrink-0 rounded bg-[#0b0b0b] px-1.5 py-0.5 text-[10px] font-medium text-white dark:bg-zinc-100 dark:text-[#0b0b0b]"
                        >
                          {t('标准', 'Standard')}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-[11px] text-stone-500 tabular-nums dark:text-zinc-400">
                      {item.isStandard && item.count === 0
                        ? t('标准预设', 'Standard preset')
                        : t(`${item.count} 件商品在用`, `${item.count} products`)}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Subtle status / rename sync / anti-duplicate feedback row */}
      {noticeText && (
        <p
          className="text-[11px] text-stone-700 dark:text-zinc-300"
          data-testid="option-combobox-notice"
        >
          {noticeText}
        </p>
      )}

      {mode === 'edit' && pendingRenames.length > 0 && (
        <div
          className="rounded-md border border-stone-200 bg-stone-50 px-3 py-2 text-[11px] text-stone-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
          data-testid="option-combobox-rename-summary"
        >
          {totalSyncVariantCount > 0
            ? t(
                `已标记 ${pendingRenames.length} 项重命名，点击「保存选项」后将原子同步 ${totalSyncVariantCount} 个关联变体。`,
                `${pendingRenames.length} rename(s) staged. Clicking Save Option will atomically sync ${totalSyncVariantCount} linked variant(s).`
              )
            : t(
                `已标记 ${pendingRenames.length} 项重命名，点击「保存选项」生效。`,
                `${pendingRenames.length} rename(s) staged. Click Save Option to apply.`
              )}
        </div>
      )}

      <p className="text-[11px] text-stone-500 dark:text-zinc-400">
        {mode === 'edit'
          ? t(
              '点击胶囊文字可原地重命名并自动同步关联变体；输入搜索全店标准值可防止空格/符号重复。',
              'Click any pill to rename in place and sync linked variants; search store standards to avoid duplicates.'
            )
          : t(
              '输入搜索全店已有标准值或按回车新建；自动忽略空格、符号与大小写防重。',
              'Search existing store values or press Enter to create; duplicates are prevented across spaces/symbols/case.'
            )}
      </p>
    </div>
  )
}
