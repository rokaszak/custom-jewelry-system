import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import { ComboBox, Header, Input, ListBox, Spinner } from '@heroui/react'
import { ComboBoxStateContext } from 'react-aria-components/ComboBox'
import { ChevronDown, ChevronLeft, ChevronRight, Plus, Xmark } from '@gravity-ui/icons'
import { get, itemSuggestions, onWrite } from '../lib/api'
import { useCatalog, useDebounced } from '../lib/hooks'
import { Highlight } from '../lib/search'
import { canSuggestLocally, localSuggest } from '../lib/itemIndex'
import { at999, qty } from '../lib/format'
import ItemDialog from './ItemDialog'
import { NoBubble, SkBox, SkLine, cx, skw } from './ui'
import { CategoryIcon } from './icons'

const INDEX_KEY = ['item-index']
const indexClients = new Set()
onWrite(() => {
  indexClients.forEach((c) => c.invalidateQueries({ queryKey: INDEX_KEY }))
})

export function stockTone(it) {
  const free = Number(it?.free || 0)
  if (free <= 0) return 'text-muted'
  const reorder = it.reorder_level === null || it.reorder_level === undefined ? null : Number(it.reorder_level)
  const low = it.low !== undefined ? !!it.low : reorder !== null && free <= reorder
  return low ? 'text-warning-strong' : 'text-success-strong'
}

export function stockText(it) {
  const free = Number(it?.free || 0)
  if (free > 0) return `${qty(free, it.unit)} in stock`
  return 'None in stock'
}

function PickerInput({ openOnFocus, pickedAt, firstKey, busy, onPick, onEscape, onBlurred, ...props }) {
  const state = use(ComboBoxStateContext)
  const isOpen = !!state?.isOpen
  const collection = state?.collection
  const focusedKey = state?.selectionManager?.focusedKey ?? null
  const pending = useRef(false)
  useEffect(() => {
    if (!state || !state.isOpen || !firstKey || !collection || !collection.getItem(firstKey)) return
    if (focusedKey !== null && collection.getItem(focusedKey)) return
    state.selectionManager.setFocusedKey(firstKey)
  }, [firstKey, isOpen, collection, focusedKey])
  useEffect(() => {
    if (!pending.current || busy) return
    pending.current = false
    if (!firstKey || !onPick) return
    onPick(firstKey)
    if (state && state.isOpen) state.close()
  }, [busy, firstKey])
  const open = () => {
    if (state && !state.isOpen) state.open(null, 'manual')
  }
  const focusOpen = () => {
    if (pickedAt && Date.now() - pickedAt.current < 600) return
    open()
  }
  const keyDownCapture = (e) => {
    if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    if (!busy || !String(e.currentTarget.value || '').trim()) return
    e.preventDefault()
    e.stopPropagation()
    pending.current = true
  }
  const keyDown = (e) => {
    if (e.key === 'Escape') pending.current = false
    if (e.key === 'Escape' && onEscape && onEscape(isOpen)) e.stopPropagation()
  }
  const blur = (e) => {
    pending.current = false
    if (onBlurred) onBlurred(e)
  }
  return <Input {...props} onClick={open} onChange={open} onFocus={openOnFocus ? focusOpen : undefined} onKeyDownCapture={keyDownCapture} onKeyDown={keyDown} onBlur={blur} />
}

function withMetalRows(items, categoryId) {
  const out = []
  const seen = new Set()
  for (const it of items) {
    if (it.metal) {
      const key = String(it.metal).toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        out.push({ id: `m:${categoryId}:${it.metal}`, metalRow: true, name: it.metal, metal: it.metal, category_id: categoryId, unit: it.unit, unit_id: it.unit_id, per_piece: false, metal_free: it.metal_free })
      }
    }
  }
  return [...out, ...items]
}

function AnyPraba() {
  return <span className="ml-1.5 inline-flex items-center bg-surface-secondary px-1.5 py-px align-middle text-[11px] font-medium text-muted">any praba</span>
}

function ItemRow({ it, categoryId, query, hideStock, anyPraba }) {
  if (it.metalRow) {
    if (hideStock) {
      return (
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <span className="flex h-[22px] w-4 shrink-0 items-center text-muted"><CategoryIcon categoryId={categoryId ?? it.category_id} className="size-4" /></span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
            <div className="break-words text-[13px] font-semibold leading-snug"><Highlight text={it.name} query={query} />{anyPraba && <AnyPraba />}</div>
          </div>
        </div>
      )
    }
    const mf = Number(it.metal_free || 0)
    return (
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <span className="flex h-[22px] w-4 shrink-0 items-center text-muted"><CategoryIcon categoryId={categoryId ?? it.category_id} className="size-4" /></span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
          <div className="break-words text-[13px] font-semibold leading-snug"><Highlight text={it.name} query={query} />{anyPraba && <AnyPraba />}</div>
          <div className="text-[11.5px] leading-snug">
            <span className={`tabular-nums ${mf > 0 ? 'text-success-strong' : 'text-muted'}`}>{mf > 0 ? `${at999(mf, it.unit)} in stock` : 'None in stock'}</span>
            <span className="text-muted"> · Enter praba and weight</span>
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="flex min-w-0 flex-1 items-start gap-2">
      <span className="flex h-[22px] w-4 shrink-0 items-center text-muted"><CategoryIcon categoryId={categoryId ?? it.category_id} className="size-4" /></span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
        <div className="break-words text-[13px] font-medium leading-snug"><Highlight text={it.name} query={query} /></div>
        {(it.code || (it.free !== undefined && !hideStock)) && (
          <div className="flex flex-wrap items-center gap-x-2 text-[11.5px] leading-snug">
            {it.free !== undefined && !hideStock && <span className={`tabular-nums ${stockTone(it)}`}>{stockText(it)}</span>}
            {it.code && <span className="text-muted"><Highlight text={it.code} query={query} /></span>}
          </div>
        )}
      </div>
    </div>
  )
}

function SkeletonItems() {
  return [0, 1, 2, 3, 4].map((n) => (
    <ListBox.Item key={`__sk${n}`} id={`__sk${n}`} textValue="" isDisabled>
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <SkBox w={16} h={16} className="mt-[3px]" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
          <SkLine size={13} lh={1.375} w={skw(n, 62)} />
          <SkLine size={11.5} lh={1.375} w={skw(n + 3, 22)} />
        </div>
      </div>
    </ListBox.Item>
  ))
}

function SectionHeader({ categoryId, children, aside }) {
  return (
    <Header className="flex items-baseline justify-between gap-2 px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted">
      <span className="flex min-w-0 items-center gap-1.5">{categoryId ? <CategoryIcon categoryId={categoryId} className="size-3.5 shrink-0" /> : null}<span className="truncate">{children}</span></span>
      {aside ? <span className="shrink-0 font-normal normal-case tracking-normal">{aside}</span> : null}
    </Header>
  )
}
const PAGE = 50

function FilterChip({ active, onClick, children, title, muted }) {
  return (
    <button
      type="button"
      title={title}
      aria-pressed={!!active}
      onClick={onClick}
      className={cx(
        'inline-flex h-7 max-w-[240px] shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap border px-2.5 text-[12.5px] transition-colors',
        active ? 'border-accent bg-accent-soft text-accent-soft-foreground' : muted ? 'border-separator bg-surface-secondary text-foreground hover:bg-default' : 'border-separator bg-surface text-foreground hover:bg-surface-secondary',
      )}
    >
      {children}
    </button>
  )
}

function keepFocus(e) {
  if (e.target.closest('input')) return
  e.preventDefault()
}

function SlideArrow({ side, onClick }) {
  const Icon = side === 'left' ? ChevronLeft : ChevronRight
  return (
    <div className={cx('pointer-events-none absolute inset-y-0 z-10 flex items-center', side === 'left' ? 'left-0 bg-linear-to-r from-overlay from-60% to-transparent pl-2 pr-5' : 'right-0 bg-linear-to-l from-overlay from-60% to-transparent pl-5 pr-2')}>
      <button type="button" aria-label={side === 'left' ? 'Scroll left' : 'Scroll right'} className="pointer-events-auto flex size-7 cursor-pointer items-center justify-center border border-separator bg-surface text-foreground hover:bg-surface-secondary" onClick={onClick}>
        <Icon className="size-3.5" />
      </button>
    </div>
  )
}

const SLIDE_PAD = 40

function ChipSlider({ children, className, watch }) {
  const ref = useRef(null)
  const drag = useRef(null)
  const target = useRef(null)
  const slideRef = useRef(null)
  const [edges, setEdges] = useState({ left: false, right: false })
  const update = useCallback(() => {
    const el = ref.current
    if (!el) return
    const left = el.scrollLeft > 2
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2
    setEdges((e) => (e.left === left && e.right === right ? e : { left, right }))
  }, [])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let acc = 0
    let last = 0
    const wheel = (e) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return
      e.preventDefault()
      const now = Date.now()
      if (now - last > 250) acc = 0
      last = now
      acc += e.deltaY * (e.deltaMode === 1 ? 16 : 1)
      if (Math.abs(acc) >= 40) {
        if (slideRef.current) slideRef.current(acc > 0 ? 1 : -1)
        acc = 0
      }
    }
    el.addEventListener('wheel', wheel, { passive: false })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    if (ro) ro.observe(el)
    return () => {
      el.removeEventListener('wheel', wheel)
      if (ro) ro.disconnect()
    }
  }, [update])
  useEffect(() => {
    update()
  })
  useEffect(() => {
    const el = ref.current
    const on = el?.querySelector('[aria-pressed="true"]')
    if (el && on) el.scrollLeft = Math.max(0, on.offsetLeft - el.clientWidth / 2 + on.offsetWidth / 2)
    update()
  }, [watch, update])
  const scrollTo = (left) => {
    const el = ref.current
    if (!el) return
    const max = Math.max(0, el.scrollWidth - el.clientWidth)
    const to = Math.min(max, Math.max(0, left))
    target.current = to
    el.scrollTo({ left: to, behavior: 'smooth' })
  }
  const stops = () => {
    const el = ref.current
    return el ? [...el.children].map((c, i) => (i === 0 ? 0 : c.offsetLeft - SLIDE_PAD)) : []
  }
  const slide = (dir) => {
    const el = ref.current
    if (!el) return
    const base = target.current ?? el.scrollLeft
    const list = stops()
    const next = dir > 0 ? list.find((x) => x > base + 1) : [...list].reverse().find((x) => x < base - 1)
    scrollTo(next ?? (dir > 0 ? el.scrollWidth : 0))
  }
  slideRef.current = slide
  const onScrolled = () => {
    const el = ref.current
    if (el && target.current !== null && Math.abs(el.scrollLeft - target.current) < 2) target.current = null
    update()
  }
  const onPointerDown = (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    drag.current = { x: e.clientX, left: ref.current.scrollLeft, moved: false, id: e.pointerId }
  }
  const onPointerMove = (e) => {
    const d = drag.current
    const el = ref.current
    if (!d || !el) return
    const dx = e.clientX - d.x
    if (!d.moved && Math.abs(dx) > 5) {
      d.moved = true
      target.current = null
      el.setPointerCapture(d.id)
    }
    if (d.moved) el.scrollLeft = d.left - dx
  }
  const endDrag = () => {
    const d = drag.current
    const el = ref.current
    drag.current = null
    if (!d || !el || !d.moved) return
    const list = stops()
    if (list.length) scrollTo(list.reduce((best, x) => (Math.abs(x - el.scrollLeft) < Math.abs(best - el.scrollLeft) ? x : best), list[0]))
    const block = (ev) => {
      ev.stopPropagation()
      ev.preventDefault()
    }
    el.addEventListener('click', block, { capture: true, once: true })
    setTimeout(() => el.removeEventListener('click', block, { capture: true }), 0)
  }
  return (
    <div className={cx('relative min-w-0', className)}>
      <div
        ref={ref}
        className="relative flex gap-1.5 overflow-x-auto px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onScroll={onScrolled}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        {children}
      </div>
      {edges.left && <SlideArrow side="left" onClick={() => slide(-1)} />}
      {edges.right && <SlideArrow side="right" onClick={() => slide(1)} />}
    </div>
  )
}

export default function ItemPicker({
  value,
  onChange,
  onCreated,
  categoryId,
  scope,
  placeholder = 'Search by name, category or detail',
  allowCreate = true,
  autoFocus,
  label,
  className,
  onlyPerPiece,
  context,
  isDisabled,
  metalRows,
  extraSections,
  onPickExtra,
  hideItem,
  itemsTitle,
  itemsOnType,
  openOnFocus,
  clearOnType,
  loading: outerLoading,
  emptyText,
  flip = true,
  hideStock,
  clearOnEmpty,
  generalMetals,
}) {
  const { catalog, categoryById } = useCatalog()
  const qc = useQueryClient()
  const [input, setInput] = useState(value?.name || '')
  const [creating, setCreating] = useState(false)
  const [seed, setSeed] = useState('')
  const [browseCat, setBrowseCat] = useState(0)
  const [ff, setFf] = useState({})
  const [openField, setOpenField] = useState(null)
  const [inStock, setInStock] = useState(false)
  const picked = useRef('')
  const pickedAt = useRef(0)
  const listRef = useRef(null)
  const typedClear = useRef(false)
  const lastPick = useRef(null)
  const cleared = useRef(null)
  const live = useRef({ input: '', value: null })
  useEffect(() => {
    if (typedClear.current && !value) {
      typedClear.current = false
      return
    }
    typedClear.current = false
    setInput(value?.name || '')
  }, [value?.id, value?.name])

  const locked = Number(categoryId) > 0
  const cat = locked ? Number(categoryId) : browseCat
  const facetsQ = useQuery({
    queryKey: ['number-facets', cat],
    queryFn: () => get(`categories/${cat}/number-facets`),
    enabled: !!cat,
    staleTime: 300_000,
  })
  const catFields = useMemo(() => {
    const facets = facetsQ.data?.facets || {}
    const out = []
    for (const f of (cat && categoryById[cat]?.fields) || []) {
      if (f.archived) continue
      if (f.type === 'select') {
        const options = (f.choices || []).filter((c) => !c.archived).map((c) => ({ key: c.id, label: c.label }))
        if (options.length) out.push({ id: f.id, name: f.name, type: 'select', options })
      } else if (f.type === 'number' && Array.isArray(facets[f.id]) && facets[f.id].length > 1) {
        out.push({ id: f.id, name: f.name, type: 'number', options: facets[f.id].map((c) => ({ key: c.key, label: c.label, range: { min: c.min, max: c.max, unit_id: c.unit_id } })) })
      }
    }
    return out
  }, [cat, categoryById, facetsQ.data])
  const activeFf = useMemo(() => {
    const out = {}
    for (const f of catFields) {
      const keys = ff[f.id] || []
      if (!keys.length) continue
      if (f.type === 'number') {
        const ranges = f.options.filter((o) => keys.includes(o.key)).map((o) => o.range)
        if (ranges.length) out[f.id] = { ranges }
      } else {
        out[f.id] = { choice_ids: keys }
      }
    }
    return out
  }, [ff, catFields])
  const ffJson = JSON.stringify(activeFf)
  const hasFf = ffJson !== '{}'
  const filtering = (!locked && !!cat) || hasFf || inStock

  const typed = input.trim()
  const searchText = typed && typed !== (value?.name || '').trim() ? typed : ''
  const term = useDebounced(searchText, 200)
  const filters = useMemo(() => ({ ...(onlyPerPiece ? { per_piece: true } : {}), ...(scope || {}) }), [onlyPerPiece, JSON.stringify(scope || {})])
  const wantItems = !itemsOnType || !!searchText || filtering
  useEffect(() => {
    indexClients.add(qc)
  }, [qc])
  const idxQ = useQuery({
    queryKey: INDEX_KEY,
    queryFn: ({ signal }) => get('items/index', undefined, { signal }),
    staleTime: 300_000,
    gcTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 0,
  })
  const idx = idxQ.data
  const idxPending = idxQ.isPending
  const localOk = !!idx && idx.complete === true && Array.isArray(idx.items) && !hasFf && canSuggestLocally(filters)
  const pageKey = `${searchText}|${cat}|${inStock ? 1 : 0}|${JSON.stringify(filters)}`
  const [more, setMore] = useState({ k: '', n: 1 })
  const localPages = more.k === pageKey ? more.n : 1
  const local = useMemo(() => {
    if (!localOk || !wantItems) return null
    return localSuggest(idx, { search: searchText, categoryId: cat, filters, inStock, perCategory: cat ? PAGE * localPages : 0 })
  }, [localOk, wantItems, idx, searchText, cat, filters, inStock, localPages])
  const miss = !!local && !!searchText && Number(local.total) === 0
  const serverMode = !localOk || miss
  const shownTerm = serverMode ? term : searchText
  const q = useInfiniteQuery({
    queryKey: ['item-suggest', term, cat || 0, JSON.stringify(filters), ffJson, inStock ? 1 : 0],
    queryFn: ({ pageParam, signal }) => itemSuggestions({
      search: term,
      category_id: cat || undefined,
      ...filters,
      in_stock: inStock ? 1 : undefined,
      filters: cat && ffJson !== '{}' ? ffJson : undefined,
      per_category: cat ? PAGE : undefined,
      offset: cat ? pageParam : undefined,
    }, { signal }),
    initialPageParam: 0,
    getNextPageParam: (last) => (last?.has_more ? Number(last.offset || 0) + PAGE : undefined),
    enabled: wantItems && !idxPending && serverMode,
    placeholderData: keepPreviousData,
    staleTime: 0,
  })
  const pages = useMemo(() => (serverMode ? q.data?.pages || [] : local ? [local] : []), [serverMode, q.data, local])
  const hasMore = serverMode ? !!q.hasNextPage : !!local?.has_more
  const fetchingMore = serverMode && q.isFetchingNextPage
  const refreshed = useRef(false)
  useEffect(() => {
    if (!miss || refreshed.current || !q.data || q.isPlaceholderData || term !== searchText) return
    if (Number(q.data.pages?.[0]?.total || 0) > 0) {
      refreshed.current = true
      qc.invalidateQueries({ queryKey: INDEX_KEY })
    }
  }, [miss, q.data, q.isPlaceholderData, term, searchText])
  const total = Number(pages[0]?.total || 0)
  const loaded = cat ? pages.reduce((n, p) => n + (p.sections?.[0]?.items || []).length, 0) : 0
  const built = useMemo(() => {
    const none = { list: [], hidden: 0, added: 0 }
    if (!wantItems || !pages.length) return none
    let list
    if (cat) {
      const first = pages[0].sections?.[0]
      list = first ? [{ ...first, items: pages.flatMap((p) => p.sections?.[0]?.items || []) }] : []
    } else {
      list = pages[0].sections || []
    }
    let hidden = 0
    let added = 0
    if (hideItem) list = list.map((s) => ({ ...s, items: s.items.filter((it) => !hideItem(it, Number(it.category_id || s.category_id), shownTerm)) }))
    if (metalRows || generalMetals) {
      list = list.map((s) => {
        const items = withMetalRows(s.items, s.category_id)
        added += items.length - s.items.length
        return { ...s, items, added: items.length - s.items.length }
      })
    }
    if (generalMetals) {
      list = list.map((s) => {
        const items = s.items.filter((it) => it.metalRow || !it.metal)
        hidden += s.items.length - items.length
        return { ...s, items, hidden: s.items.length - items.length }
      })
    }
    list = list.filter((s) => s.items.length > 0)
    if (itemsTitle && !cat && list.length) list = [{ category_id: null, name: itemsTitle, total: 0, flat: true, items: list.flatMap((s) => s.items.map((it) => (it.category_id ? it : { ...it, category_id: s.category_id }))) }]
    return { list, hidden, added }
  }, [pages, cat, metalRows, generalMetals, hideItem, itemsTitle, wantItems, shownTerm])
  const sections = built.list
  const extras = useMemo(() => (extraSections ? extraSections(searchText, { categoryId: cat || 0, fieldFilters: hasFf }) : []), [extraSections, searchText, cat, hasFf])
  const itemsLoading = wantItems && (idxPending || (serverMode && (!q.data || q.isPlaceholderData || term !== searchText)))

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [cat, ffJson, inStock, shownTerm])
  useEffect(() => {
    const el = listRef.current
    if (!el || !hasMore || fetchingMore || el.scrollHeight > el.clientHeight + 160) return
    if (!serverMode) setMore({ k: pageKey, n: localPages + 1 })
    else if (!q.isPlaceholderData) q.fetchNextPage()
  }, [pages, hasMore, fetchingMore, q.isPlaceholderData])

  const byId = useMemo(() => {
    const map = new Map()
    for (const s of sections) for (const it of s.items) map.set(String(it.id), it.category_id ? it : { ...it, category_id: s.category_id })
    return map
  }, [sections])
  const extraById = useMemo(() => new Map(extras.flatMap((s) => s.entries.map((e) => [String(e.id), e]))), [extras])
  const showSelected = !!(value?.id && value?.name && !byId.has(String(value.id)) && !extraById.has(String(value.id)))
  const anyRows = extras.some((s) => s.entries.length > 0) || sections.some((s) => s.items.length > 0)
  const firstKey = useMemo(() => {
    if (!searchText || outerLoading) return null
    for (const s of extras) for (const e of s.entries) return String(e.id)
    if (itemsLoading) return null
    for (const s of sections) for (const it of s.items) return String(it.id)
    return null
  }, [searchText, outerLoading, extras, itemsLoading, sections])
  const busy = !!outerLoading || (wantItems && (!!searchText || filtering) && (idxPending || (serverMode && (term !== searchText || (q.isFetching && !q.isFetchingNextPage)))))

  const pickCategory = (id) => {
    setBrowseCat(id)
    setFf({})
    setOpenField(null)
    if (!id) setInStock(false)
  }
  const toggleChoice = (fieldId, choiceId) => setFf((cur) => {
    const ids = cur[fieldId] || []
    return { ...cur, [fieldId]: ids.includes(choiceId) ? ids.filter((x) => x !== choiceId) : [...ids, choiceId] }
  })
  const clearFilters = () => {
    setFf({})
    setOpenField(null)
    setInStock(false)
  }
  const loadMore = () => {
    if (!hasMore || fetchingMore) return
    if (!serverMode) setMore({ k: pageKey, n: localPages + 1 })
    else q.fetchNextPage()
  }
  const onScroll = (e) => {
    const el = e.currentTarget
    if (el.scrollTop + el.clientHeight > el.scrollHeight - 160) loadMore()
  }

  const type = (v) => {
    setInput(v)
    if (clearOnType && value && v !== value.name && v !== picked.current) {
      const prev = lastPick.current
      cleared.current = { value, full: prev && String(prev.id) === String(value.id) ? prev : null }
      typedClear.current = true
      onChange(null)
    } else if (clearOnEmpty && value && v.trim() === '') {
      typedClear.current = true
      onChange(null)
    }
  }

  const escape = (wasOpen) => {
    const c = cleared.current
    if (c && !value) {
      cleared.current = null
      pickedAt.current = Date.now()
      if (c.full && c.full.kind === 'extra' && onPickExtra) {
        picked.current = c.full.obj.label
        lastPick.current = c.full
        onPickExtra(c.full.obj)
        setInput(c.full.obj.label)
      } else {
        const obj = c.full ? c.full.obj : c.value
        picked.current = obj.name
        onChange(obj)
        setInput(obj.name || '')
      }
      return true
    }
    const shown = value?.name || ''
    if (input !== shown) {
      setInput(shown)
      return true
    }
    return wasOpen
  }

  live.current = { input, value }
  const blurred = (e) => {
    const el = e?.target
    const to = e?.relatedTarget
    if (to && typeof to.closest === 'function' && to.closest('[role="listbox"], [data-slot="combo-box-popover"]')) return
    setTimeout(() => {
      if (el && document.activeElement === el) return
      cleared.current = null
      const { input: now, value: v } = live.current
      if (!clearOnType && v && v.name && now !== v.name) setInput(v.name)
    }, 60)
  }

  const startCreate = () => {
    setSeed(searchText)
    setCreating(true)
  }

  const select = (key) => {
    if (key === null || key === undefined) return
    const k = String(key)
    if (k.startsWith('__')) return
    const extra = extraById.get(k)
    cleared.current = null
    if (extra) {
      pickedAt.current = Date.now()
      picked.current = extra.label
      lastPick.current = { kind: 'extra', id: k, obj: extra }
      if (onPickExtra) onPickExtra(extra)
      setInput(extra.label)
      return
    }
    if (value && String(value.id) === k) {
      pickedAt.current = Date.now()
      setInput(value.name || '')
      return
    }
    const it = byId.get(k)
    if (it) {
      pickedAt.current = Date.now()
      picked.current = it.name
      lastPick.current = { kind: 'item', id: k, obj: it }
      onChange(it)
      setInput(it.name)
    }
  }

  const empty = emptyText ? emptyText(searchText, filtering) : searchText ? `No items match “${searchText}”.` : filtering ? 'No items match these filters.' : 'No items yet.'
  const categories = (catalog.categories || []).filter((c) => !c.archived)
  const fieldOpen = catFields.find((f) => f.id === openField) || null
  const shownLoaded = generalMetals ? Math.max(0, loaded - built.hidden + built.added) : loaded
  const shownTotal = generalMetals ? Math.max(shownLoaded, total - built.hidden + built.added) : total
  const footerText = cat && shownTotal > 0 ? `${Math.min(shownLoaded, shownTotal)} of ${shownTotal}` : ''

  return (
    <NoBubble>
      <ComboBox
        className={className || 'w-full'}
        aria-label={label || placeholder}
        inputValue={input}
        onInputChange={type}
        selectedKey={value?.id ? String(value.id) : null}
        onSelectionChange={select}
        defaultFilter={() => true}
        menuTrigger="manual"
        allowsEmptyCollection
        isDisabled={isDisabled}
      >
        <ComboBox.InputGroup>
          <PickerInput placeholder={placeholder} autoFocus={autoFocus} openOnFocus={openOnFocus} pickedAt={pickedAt} firstKey={firstKey} busy={busy} onPick={select} onEscape={escape} onBlurred={blurred} />
          <ComboBox.Trigger>{busy ? <Spinner size="sm" aria-label="Loading" /> : undefined}</ComboBox.Trigger>
        </ComboBox.InputGroup>
        <ComboBox.Popover placement="bottom start" shouldFlip={flip} className="flex h-[460px] w-(--trigger-width) !min-w-[min(460px,calc(100vw-16px))] max-w-[calc(100vw-16px)] flex-col !overflow-hidden">
          <div className="flex shrink-0 flex-col gap-1.5 border-b border-separator bg-overlay py-2" onMouseDown={keepFocus}>
            {!locked && (
              <ChipSlider watch={cat}>
                {(hasFf || inStock) && (
                  <FilterChip muted onClick={clearFilters}>
                    <Xmark className="size-3 shrink-0" />
                    <span>Clear filters</span>
                  </FilterChip>
                )}
                <FilterChip active={!cat} onClick={() => pickCategory(0)}>All</FilterChip>
                {categories.map((c) => (
                  <FilterChip key={c.id} active={cat === c.id} onClick={() => pickCategory(cat === c.id ? 0 : c.id)}>
                    <CategoryIcon categoryId={c.id} className="size-3.5 shrink-0" />
                    <span className="truncate">{c.name}</span>
                  </FilterChip>
                ))}
              </ChipSlider>
            )}
            {!!cat && (
              <ChipSlider watch={cat}>
                {locked && (hasFf || inStock) && (
                  <FilterChip muted onClick={clearFilters}>
                    <Xmark className="size-3 shrink-0" />
                    <span>Clear filters</span>
                  </FilterChip>
                )}
                {!hideStock && <FilterChip active={inStock} onClick={() => setInStock((v) => !v)}>In stock</FilterChip>}
                {catFields.map((f) => {
                  const keys = ff[f.id] || []
                  const names = f.options.filter((o) => keys.includes(o.key)).map((o) => o.label)
                  return (
                    <FilterChip key={f.id} active={keys.length > 0 || openField === f.id} title={names.join(', ')} onClick={() => setOpenField(openField === f.id ? null : f.id)}>
                      <span className="truncate">{names.length ? `${f.name}: ${names.join(', ')}` : f.name}</span>
                      <ChevronDown className={cx('size-3 shrink-0 transition-transform', openField === f.id && 'rotate-180')} />
                    </FilterChip>
                  )
                })}
              </ChipSlider>
            )}
            {fieldOpen && (
              <ChipSlider className="-mb-2 border-t border-separator bg-surface-secondary/60 py-2" watch={openField}>
                {fieldOpen.options.map((o) => (
                  <FilterChip key={o.key} active={(ff[fieldOpen.id] || []).includes(o.key)} onClick={() => toggleChoice(fieldOpen.id, o.key)}>
                    <span className="truncate">{o.label}</span>
                  </FilterChip>
                ))}
              </ChipSlider>
            )}
          </div>
          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain" onScroll={onScroll}>
            {showSelected && !anyRows && !outerLoading && !itemsLoading && <div className="px-3 py-3 text-[13px] text-muted">{empty}</div>}
            <ListBox renderEmptyState={() => <div className="px-3 py-3 text-[13px] text-muted">{empty}</div>}>
              {outerLoading ? (
                <SkeletonItems />
              ) : (
                <>
                  {extras.map((s) => (
                    <ListBox.Section key={`__x${s.key}`} id={`__x${s.key}`}>
                      <SectionHeader categoryId={s.categoryId}>{s.title}</SectionHeader>
                      {s.entries.map((e) => (
                        <ListBox.Item key={String(e.id)} id={String(e.id)} textValue={e.label}>
                          {e.render()}
                        </ListBox.Item>
                      ))}
                    </ListBox.Section>
                  ))}
                  {itemsLoading ? (
                    <SkeletonItems />
                  ) : (
                    <>
                      {sections.map((s) => {
                        const shown = generalMetals ? s.items.length : s.items.filter((i) => !i.metalRow).length
                        const sTotal = generalMetals ? Math.max(shown, Number(s.total || 0) - Number(s.hidden || 0) + Number(s.added || 0)) : s.total
                        const more = !cat && !s.flat && sTotal > shown
                        return (
                          <ListBox.Section key={s.flat ? '__items' : `c${s.category_id}`} id={s.flat ? '__items' : `c${s.category_id}`}>
                            <SectionHeader
                              categoryId={s.category_id}
                              aside={more && !locked ? (
                                <button type="button" className="cursor-pointer text-accent hover:underline" onMouseDown={keepFocus} onClick={() => pickCategory(Number(s.category_id))}>{`See all ${sTotal}`}</button>
                              ) : null}
                            >
                              {s.name}
                            </SectionHeader>
                            {s.items.map((it) => (
                              <ListBox.Item key={String(it.id)} id={String(it.id)} textValue={it.name}>
                                <ItemRow it={it} categoryId={s.flat ? it.category_id : s.category_id} query={shownTerm} hideStock={hideStock} anyPraba={!!generalMetals} />
                              </ListBox.Item>
                            ))}
                          </ListBox.Section>
                        )
                      })}
                      {showSelected && (
                        <ListBox.Section key="__selected" id="__selected" aria-label="Selected" className="hidden">
                          <ListBox.Item key={String(value.id)} id={String(value.id)} textValue={value.name} isDisabled className="hidden">
                            {value.name}
                          </ListBox.Item>
                        </ListBox.Section>
                      )}
                    </>
                  )}
                </>
              )}
            </ListBox>
            {fetchingMore && (
              <div className="flex justify-center py-3" aria-label="Loading more">
                <Spinner size="sm" />
              </div>
            )}
          </div>
          {(footerText || allowCreate) && (
            <div className="flex shrink-0 items-center gap-2 border-t border-separator bg-overlay px-3 py-1.5" onMouseDown={keepFocus}>
              <span className="min-w-0 flex-1 truncate text-[12px] text-muted">{footerText}</span>
              {allowCreate && (
                <button type="button" className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 px-2 text-[12.5px] font-medium text-accent hover:bg-accent-soft" onClick={startCreate}>
                  <Plus className="size-4 shrink-0" />
                  <span className="max-w-[200px] truncate">{searchText ? `Create “${searchText}”` : 'Create new item'}</span>
                </button>
              )}
            </div>
          )}
        </ComboBox.Popover>
      </ComboBox>
      {allowCreate && (
        <ItemDialog
          isOpen={creating}
          onClose={() => setCreating(false)}
          categoryId={categoryId}
          defaultCategoryId={cat || sections[0]?.category_id}
          initialName={seed}
          context={context}
          onSaved={(it) => {
            if (!it) return
            if (onCreated) {
              onCreated(it)
              return
            }
            onChange(it)
            setInput(it.name)
          }}
        />
      )}
    </NoBubble>
  )
}
