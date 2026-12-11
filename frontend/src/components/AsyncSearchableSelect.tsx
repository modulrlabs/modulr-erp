import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Check, ChevronDown, Loader2, Search, X } from 'lucide-react';
import type { PaginatedResponse } from '../types/erp';

export interface AsyncSearchableSelectProps<T> {
  id?: string;
  ariaLabel?: string;
  value: string;
  onChange: (value: string, item: T | null) => void;
  fetchPage: (params: {
    page: number;
    pageSize: number;
    search: string;
  }) => Promise<PaginatedResponse<T>>;
  queryKeyPrefix: readonly unknown[];
  getOptionValue: (item: T) => string;
  getOptionLabel: (item: T) => string;
  getOptionSublabel?: (item: T) => string | undefined;
  placeholder?: string;
  searchPlaceholder?: string;
  clearLabel?: string;
  allowClear?: boolean;
  selectedLabelFallback?: string;
  disabled?: boolean;
  pageSize?: number;
  debounceMs?: number;
  emptyMessage?: string;
  className?: string;
}

interface PopoverCoords {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxListHeight: number;
}

export function AsyncSearchableSelect<T>({
  id,
  ariaLabel,
  value,
  onChange,
  fetchPage,
  queryKeyPrefix,
  getOptionValue,
  getOptionLabel,
  getOptionSublabel,
  placeholder = '-- Select --',
  searchPlaceholder = 'Type to search...',
  clearLabel,
  allowClear = false,
  selectedLabelFallback,
  disabled = false,
  pageSize = 25,
  debounceMs = 250,
  emptyMessage = 'No matching records found.',
  className = '',
}: AsyncSearchableSelectProps<T>) {
  const generatedId = useId();
  const listboxId = `${generatedId}-listbox`;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const [isOpen, setIsOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [selectedCache, setSelectedCache] = useState<{ val: string; label: string } | null>(null);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchText.trim());
    }, debounceMs);
    return () => window.clearTimeout(timer);
  }, [searchText, debounceMs]);

  const infiniteQuery = useInfiniteQuery({
    queryKey: [...queryKeyPrefix, { search: debouncedSearch, pageSize }],
    queryFn: ({ pageParam }) =>
      fetchPage({
        page: pageParam,
        pageSize,
        search: debouncedSearch,
      }),
    initialPageParam: 1,
    getNextPageParam: (lastPage, allPages) => (lastPage.next ? allPages.length + 1 : undefined),
    enabled: isOpen && !disabled,
    staleTime: 15_000,
  });

  const items = useMemo(() => {
    const seen = new Set<string>();
    const list: T[] = [];
    for (const page of infiniteQuery.data?.pages ?? []) {
      for (const row of page.results ?? []) {
        const key = getOptionValue(row);
        if (!seen.has(key)) {
          seen.add(key);
          list.push(row);
        }
      }
    }
    return list;
  }, [infiniteQuery.data, getOptionValue]);

  const matchedItem = useMemo(
    () => items.find((item) => getOptionValue(item) === value) ?? null,
    [items, value, getOptionValue]
  );

  const displayLabel = useMemo(() => {
    if (!value) {
      return allowClear ? clearLabel || placeholder : placeholder;
    }
    if (matchedItem) {
      return getOptionLabel(matchedItem);
    }
    if (selectedCache && selectedCache.val === value) {
      return selectedCache.label;
    }
    if (selectedLabelFallback) {
      return selectedLabelFallback;
    }
    return placeholder;
  }, [
    value,
    allowClear,
    clearLabel,
    placeholder,
    matchedItem,
    getOptionLabel,
    selectedCache,
    selectedLabelFallback,
  ]);

  const updatePopoverPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const margin = 8;

    const width = Math.min(Math.max(rect.width, 280), viewportW - margin * 2);
    const left = Math.max(margin, Math.min(rect.left, viewportW - width - margin));

    const spaceBelow = viewportH - rect.bottom;
    const spaceAbove = rect.top;
    const searchHeaderHeight = 56;

    if (spaceBelow >= 240 || spaceBelow >= spaceAbove) {
      setCoords({
        top: rect.bottom + 4,
        left,
        width,
        maxListHeight: Math.max(140, Math.min(260, spaceBelow - searchHeaderHeight - 16)),
      });
    } else {
      setCoords({
        bottom: viewportH - rect.top + 4,
        left,
        width,
        maxListHeight: Math.max(140, Math.min(260, spaceAbove - searchHeaderHeight - 16)),
      });
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    updatePopoverPosition();

    const focusTimer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 10);

    const handleScrollOrResize = () => updatePopoverPosition();
    const handleOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setIsOpen(false);
    };

    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    document.addEventListener('pointerdown', handleOutsidePointer);

    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
      document.removeEventListener('pointerdown', handleOutsidePointer);
    };
  }, [isOpen, updatePopoverPosition]);

  const totalOptionsCount = (allowClear ? 1 : 0) + items.length;

  const clampHighlight = useCallback(
    (idx: number) => {
      if (totalOptionsCount <= 0) return 0;
      if (idx < 0) return 0;
      if (idx >= totalOptionsCount) return totalOptionsCount - 1;
      return idx;
    },
    [totalOptionsCount]
  );

  useEffect(() => {
    if (!isOpen) return;
    const node = optionRefs.current[highlightedIndex];
    if (node) {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightedIndex, isOpen]);

  const handleSelectClear = () => {
    setSelectedCache(null);
    onChange('', null);
    setIsOpen(false);
    setSearchText('');
    setDebouncedSearch('');
    setHighlightedIndex(0);
    triggerRef.current?.focus();
  };

  const handleSelectItem = (item: T) => {
    const val = getOptionValue(item);
    const label = getOptionLabel(item);
    setSelectedCache({ val, label });
    onChange(val, item);
    setIsOpen(false);
    setSearchText('');
    setDebouncedSearch('');
    setHighlightedIndex(0);
    triggerRef.current?.focus();
  };

  const handleKeyboard = (e: React.KeyboardEvent) => {
    if (disabled) return;

    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setHighlightedIndex(0);
        setIsOpen(true);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      setIsOpen(false);
      triggerRef.current?.focus();
      return;
    }

    if (e.key === 'Tab') {
      setIsOpen(false);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => clampHighlight(prev + 1));
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => clampHighlight(prev - 1));
      return;
    }

    if (e.key === 'Home') {
      e.preventDefault();
      setHighlightedIndex(0);
      return;
    }

    if (e.key === 'End') {
      e.preventDefault();
      setHighlightedIndex(Math.max(0, totalOptionsCount - 1));
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      const idx = clampHighlight(highlightedIndex);
      if (allowClear) {
        if (idx === 0) {
          handleSelectClear();
          return;
        }
        const item = items[idx - 1];
        if (item) handleSelectItem(item);
      } else {
        const item = items[idx];
        if (item) handleSelectItem(item);
      }
    }
  };

  const handleListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (
      el.scrollTop + el.clientHeight >= el.scrollHeight - 40 &&
      infiniteQuery.hasNextPage &&
      !infiniteQuery.isFetchingNextPage
    ) {
      void infiniteQuery.fetchNextPage();
    }
  };

  const popoverNode =
    isOpen && coords && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={popoverRef}
            onKeyDown={handleKeyboard}
            style={{
              position: 'fixed',
              top: coords.top !== undefined ? `${coords.top}px` : undefined,
              bottom: coords.bottom !== undefined ? `${coords.bottom}px` : undefined,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              zIndex: 100,
            }}
            className="rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
          >
            <div className="border-b border-slate-100 bg-slate-50 p-2">
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2.5 h-4 w-4 text-slate-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchText}
                  onChange={(e) => {
                    setSearchText(e.target.value);
                    setHighlightedIndex(0);
                  }}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  className="block w-full min-h-[40px] rounded-lg border border-slate-300 bg-white pl-8 pr-8 py-1.5 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
                />
                {searchText && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setSearchText('');
                      setDebouncedSearch('');
                      setHighlightedIndex(0);
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel || placeholder}
              onScroll={handleListScroll}
              style={{ maxHeight: `${coords.maxListHeight}px` }}
              className="overflow-y-auto py-1 divide-y divide-slate-50"
            >
              {allowClear && (
                <button
                  ref={(el) => {
                    optionRefs.current[0] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={value === ''}
                  onClick={handleSelectClear}
                  className={`w-full min-h-[44px] flex items-center justify-between gap-2 px-3 py-2 text-left text-xs sm:text-sm transition-colors cursor-pointer ${
                    highlightedIndex === 0 ? 'bg-indigo-50 text-indigo-900' : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="truncate font-semibold">{clearLabel || placeholder}</span>
                  {value === '' && <Check className="h-4 w-4 shrink-0 text-indigo-600" />}
                </button>
              )}

              {infiniteQuery.isLoading ? (
                <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                  <span>Loading...</span>
                </div>
              ) : infiniteQuery.isError ? (
                <div className="px-3 py-4 text-center text-xs text-red-600">
                  Unable to load options. Please try again.
                </div>
              ) : items.length === 0 ? (
                <div className="px-3 py-5 text-center text-xs text-slate-500">{emptyMessage}</div>
              ) : (
                items.map((item, idx) => {
                  const optVal = getOptionValue(item);
                  const optLabel = getOptionLabel(item);
                  const sublabel = getOptionSublabel?.(item);
                  const isSelected = optVal === value;
                  const optionIndex = (allowClear ? 1 : 0) + idx;
                  const isHighlighted = highlightedIndex === optionIndex;

                  return (
                    <button
                      key={optVal}
                      ref={(el) => {
                        optionRefs.current[optionIndex] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => handleSelectItem(item)}
                      className={`w-full min-h-[44px] flex items-center justify-between gap-2 px-3 py-2 text-left transition-colors cursor-pointer ${
                        isHighlighted
                          ? 'bg-indigo-50 text-indigo-950'
                          : isSelected
                          ? 'bg-slate-50 text-indigo-900'
                          : 'text-slate-800 hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs sm:text-sm font-medium">{optLabel}</div>
                        {sublabel && (
                          <div className="truncate text-[11px] text-slate-500">{sublabel}</div>
                        )}
                      </div>
                      {isSelected && <Check className="h-4 w-4 shrink-0 text-indigo-600" />}
                    </button>
                  );
                })
              )}

              {infiniteQuery.isFetchingNextPage && (
                <div className="flex items-center justify-center gap-1.5 py-2.5 text-[11px] font-semibold text-slate-500">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                  <span>Loading more...</span>
                </div>
              )}
            </div>
          </div>,
          document.body
        )
      : null;

  const showClearButton = allowClear && Boolean(value) && !disabled;

  return (
    <div className={`relative flex items-center w-full ${className}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => {
          setIsOpen((prev) => {
            if (!prev) setHighlightedIndex(0);
            return !prev;
          });
        }}
        onKeyDown={handleKeyboard}
        className={`flex w-full min-h-[44px] items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-xs sm:text-sm transition-colors focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600 disabled:bg-slate-100 disabled:text-slate-500 ${
          showClearButton ? 'pr-14' : ''
        }`}
      >
        <span className={`truncate ${value ? 'font-medium text-slate-900' : 'text-slate-500'}`}>
          {displayLabel}
        </span>
        {!showClearButton && (
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        )}
      </button>

      {showClearButton && (
        <div className="absolute right-1.5 flex items-center gap-0.5">
          <button
            type="button"
            aria-label="Clear selection"
            onClick={handleSelectClear}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
          <ChevronDown
            className={`h-4 w-4 pointer-events-none text-slate-400 mr-1 transition-transform ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        </div>
      )}

      {popoverNode}
    </div>
  );
}
