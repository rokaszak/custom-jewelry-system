import { createElement, Fragment } from 'react'

const MAX_TOKENS = 6
const WORD = /[\p{L}\p{N}](?:[\p{L}\p{N}.,]*[\p{L}\p{N}])?/gu
const NUMBER = /^\d+(\.\d+)?$/

function fold(text) {
  return String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

function clean(word) {
  return /^\d+,\d+$/.test(word) ? word.replace(',', '.') : word
}

export function searchTokens(query) {
  const out = []
  for (const m of fold(query).matchAll(WORD)) {
    const text = clean(m[0])
    out.push({ text, num: NUMBER.test(text) ? Number(text) : null })
    if (out.length >= MAX_TOKENS) break
  }
  return out
}

function levenshtein(a, b) {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

function typoLimit(len) {
  if (len >= 8) return 2
  return len >= 5 ? 1 : 0
}

function matchWord(token, word, last) {
  const t = token.text
  if (word === t) return [0, word.length]
  if (token.num !== null) {
    if (NUMBER.test(word) && Math.abs(Number(word) - token.num) < 1e-7) return [0, word.length]
    if (last && NUMBER.test(word) && word.startsWith(t)) return [0, t.length]
    return null
  }
  if (word.startsWith(t)) return [0, t.length]
  if (t.length >= 3) {
    const at = word.indexOf(t)
    if (at >= 0) return [at, at + t.length]
  }
  const limit = typoLimit(t.length)
  if (limit > 0 && !NUMBER.test(word)) {
    if (Math.abs(word.length - t.length) <= limit && levenshtein(t, word) <= limit) return [0, word.length]
    if (word.length > t.length && (levenshtein(t, word.slice(0, t.length)) <= limit || levenshtein(t, word.slice(0, t.length + 1)) <= limit)) return [0, Math.min(word.length, t.length + 1)]
  }
  return null
}

export function wordScore(token, word, last) {
  const t = token.text
  if (word === t) return 3
  if (token.num !== null) {
    if (NUMBER.test(word) && Math.abs(Number(word) - token.num) < 1e-7) return 3
    if (last && NUMBER.test(word) && word.startsWith(t)) return 1
    return 0
  }
  if (word.startsWith(t)) return 2
  if (t.length >= 3 && word.includes(t)) return 1
  const limit = typoLimit(t.length)
  if (limit > 0 && !NUMBER.test(word)) {
    if (Math.abs(word.length - t.length) <= limit && levenshtein(t, word) <= limit) return 0.75
    if (word.length > t.length && (levenshtein(t, word.slice(0, t.length)) <= limit || levenshtein(t, word.slice(0, t.length + 1)) <= limit)) return 0.5
  }
  return 0
}

export function highlightRanges(text, query) {
  const tokens = Array.isArray(query) ? query : searchTokens(query)
  if (!tokens.length || !text) return []
  const source = String(text)
  const ranges = []
  for (const m of source.matchAll(WORD)) {
    const chars = Array.from(m[0])
    const folded = chars.map((c) => fold(c))
    if (folded.some((f) => f.length !== 1)) {
      const word = clean(fold(m[0]))
      for (let k = 0; k < tokens.length; k++) {
        if (matchWord(tokens[k], word, k === tokens.length - 1)) {
          ranges.push([m.index, m.index + m[0].length])
          break
        }
      }
      continue
    }
    const word = clean(folded.join(''))
    let best = null
    for (let k = 0; k < tokens.length; k++) {
      const hit = matchWord(tokens[k], word, k === tokens.length - 1)
      if (hit && (!best || hit[1] - hit[0] > best[1] - best[0])) best = hit
    }
    if (!best) continue
    const offsets = []
    let pos = m.index
    for (const c of chars) {
      offsets.push(pos)
      pos += c.length
    }
    offsets.push(pos)
    ranges.push([offsets[best[0]], offsets[best[1]]])
  }
  return ranges
}

export function Highlight({ text, query }) {
  const value = text == null ? '' : String(text)
  const ranges = query ? highlightRanges(value, query) : []
  if (!ranges.length) return value
  const parts = []
  let at = 0
  ranges.forEach(([s, e], i) => {
    if (s > at) parts.push(value.slice(at, s))
    parts.push(createElement('mark', { key: i, className: 'cjs-hl' }, value.slice(s, e)))
    at = e
  })
  if (at < value.length) parts.push(value.slice(at))
  return createElement(Fragment, null, ...parts)
}
