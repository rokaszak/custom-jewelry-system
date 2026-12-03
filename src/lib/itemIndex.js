import { searchTokens, wordScore } from './search'

const LIMIT = 40
const prepared = new WeakMap()

function prepare(index) {
  let p = prepared.get(index)
  if (p) return p
  const cats = new Map()
  for (const c of index.categories || []) cats.set(Number(c.id), { name: c.name, sort: Number(c.sort || 0), words: Array.isArray(c.words) ? c.words : [] })
  const rows = []
  for (const raw of index.items || []) {
    if (!raw || raw.id === undefined || raw.id === null) continue
    const { index: words, ...it } = raw
    const w = words || {}
    rows.push({
      it,
      id: Number(it.id),
      cid: Number(it.category_id || 0),
      usage: Number(it.usage || 0),
      metalKey: w.metal ?? null,
      doc: [
        { words: Array.isArray(w.name) ? w.name : [], weight: 1 },
        { words: Array.isArray(w.code) ? w.code : [], weight: 1 },
        { words: Array.isArray(w.values) ? w.values : [], weight: 0.8 },
        { words: cats.get(Number(it.category_id || 0))?.words || [], weight: 0.5 },
      ],
    })
  }
  p = { cats, rows }
  prepared.set(index, p)
  return p
}

function score(tokens, doc) {
  const last = tokens.length - 1
  let total = 0
  let inName = 0
  for (let k = 0; k < tokens.length; k++) {
    let best = 0
    let nameHit = false
    for (let g = 0; g < doc.length; g++) {
      for (const word of doc[g].words) {
        const s = wordScore(tokens[k], word, k === last) * doc[g].weight
        if (s > best) best = s
        if (g === 0 && s > 0) nameHit = true
      }
    }
    if (best <= 0) return 0
    total += best
    if (nameHit) inName++
  }
  if (inName === tokens.length) total += 2
  const query = tokens.map((t) => t.text).join(' ')
  const nameWords = doc[0].words
  const name = nameWords.join(' ')
  if (name === query) total += 10
  else if (name !== '' && name.startsWith(query)) total += 3
  else if (nameWords.length && wordScore(tokens[0], nameWords[0], last === 0) > 0) total += 1
  return total
}

function caseCmp(a, b) {
  const x = String(a || '').toLowerCase()
  const y = String(b || '').toLowerCase()
  return x < y ? -1 : x > y ? 1 : 0
}

function truthy(v) {
  return v === true || v === 1 || /^(1|true|yes|on)$/i.test(String(v ?? ''))
}

function groupMetals(items) {
  const groups = new Map()
  for (const r of items) {
    const k = r.it.metal !== null && r.it.metal !== undefined ? `m${r.cid}|${r.metalKey ?? String(r.it.metal).toLowerCase()}` : `i${r.id}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(r)
  }
  const out = []
  for (const list of groups.values()) {
    if (list.length > 1) {
      list.sort((a, b) => {
        const pa = a.it.praba ?? -1
        const pb = b.it.praba ?? -1
        return pa === pb ? a.id - b.id : pb - pa
      })
    }
    for (const r of list) out.push(r)
  }
  return out
}

export function canSuggestLocally(filters) {
  return Object.keys(filters || {}).every((k) => k === 'per_piece' || k === 'returnable')
}

export function localSuggest(index, { search = '', categoryId = 0, filters = {}, inStock = false, perCategory = 0 } = {}) {
  const { cats, rows: all } = prepare(index)
  const cat = Number(categoryId) || 0
  const browse = cat > 0
  const per = Math.max(1, Number(perCategory) || (browse ? 40 : 6))
  let rows = all.filter((r) => {
    if (browse && r.cid !== cat) return false
    for (const flag of ['per_piece', 'returnable']) {
      const raw = filters[flag]
      if (raw === undefined || raw === null || raw === '') continue
      if (!!r.it[flag] !== truthy(raw)) return false
    }
    if (inStock && !(Number(r.it.free || 0) > 0)) return false
    return true
  })
  const tokens = searchTokens(search)
  const scoreOf = new Map()
  const countMap = new Map()
  let total = 0
  let cap = per
  if (tokens.length) {
    const ranked = []
    for (const r of rows) {
      const s = score(tokens, r.doc)
      if (s > 0) ranked.push({ r, s })
    }
    ranked.sort((a, b) => {
      if (a.s !== b.s) return b.s - a.s
      const la = [...String(a.r.it.name || '')].length
      const lb = [...String(b.r.it.name || '')].length
      if (la !== lb) return la - lb
      const c = caseCmp(a.r.it.name, b.r.it.name)
      return c !== 0 ? c : a.r.id - b.r.id
    })
    const rankOf = new Map()
    ranked.forEach((x, pos) => {
      countMap.set(x.r.cid, (countMap.get(x.r.cid) || 0) + 1)
      rankOf.set(x.r.id, pos)
    })
    total = ranked.length
    let pick
    if (browse) {
      pick = ranked.slice(0, per)
    } else {
      pick = ranked.slice(0, LIMIT)
      const floor = pick.length ? pick[pick.length - 1].s : 0
      for (const x of ranked.slice(LIMIT, LIMIT + 500)) {
        if (x.s < floor) break
        pick.push(x)
      }
    }
    for (const x of pick) scoreOf.set(x.r.id, x.s)
    rows = pick.map((x) => x.r)
    if (browse) {
      rows.sort((a, b) => rankOf.get(a.id) - rankOf.get(b.id))
    } else {
      rows.sort((a, b) => {
        const sa = scoreOf.get(a.id)
        const sb = scoreOf.get(b.id)
        if (sa !== sb) return sb - sa
        if (a.usage !== b.usage) return b.usage - a.usage
        return rankOf.get(a.id) - rankOf.get(b.id)
      })
      rows = rows.slice(0, LIMIT)
      cap = LIMIT
    }
  } else {
    for (const r of rows) countMap.set(r.cid, (countMap.get(r.cid) || 0) + 1)
    total = rows.length
    rows = browse ? rows.slice(0, per) : rows.slice(0, 2000)
  }
  const sections = new Map()
  for (const r of rows) {
    let s = sections.get(r.cid)
    if (!s) {
      const c = cats.get(r.cid)
      s = { category_id: r.cid, name: c?.name ?? r.it.category ?? '', sort: c?.sort ?? 0, usage: 0, best: 0, total: countMap.get(r.cid) || 0, rows: [] }
      sections.set(r.cid, s)
    }
    s.usage += r.usage
    s.best = Math.max(s.best, scoreOf.get(r.id) || 0)
    if (s.rows.length < cap) s.rows.push(r)
  }
  const list = [...sections.values()].sort((a, b) => {
    if (a.best !== b.best) return b.best - a.best
    if (a.usage !== b.usage) return b.usage - a.usage
    if (a.sort !== b.sort) return a.sort - b.sort
    return a.category_id - b.category_id
  })
  return {
    search,
    total,
    offset: 0,
    has_more: browse && rows.length < total,
    local: true,
    sections: list.map((s) => ({ category_id: s.category_id, name: s.name, usage: s.usage, total: s.total, items: groupMetals(s.rows).map((r) => r.it) })),
  }
}
