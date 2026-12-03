const requests = new Map()

export function requestAdd(orderId) {
  const id = Number(orderId) || 0
  if (!id) return
  requests.set(id, Date.now())
  window.dispatchEvent(new CustomEvent('cjs-inv-add', { detail: id }))
}

export function takeAddRequest(orderId) {
  const id = Number(orderId) || 0
  const at = requests.get(id)
  if (!at) return false
  requests.delete(id)
  return Date.now() - at < 15000
}
