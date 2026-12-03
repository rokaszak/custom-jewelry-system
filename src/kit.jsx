import './styles.css'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@heroui/react'
import { UNSAFE_PortalProvider } from 'react-aria'
import ToastHost from './components/ToastHost'
import { ConfirmProvider } from './components/ui'
import ItemPicker from './components/ItemPicker'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false },
    mutations: { retry: 0 },
  },
})

let portal = null
function portalContainer() {
  if (!portal) {
    portal = document.createElement('div')
    portal.className = 'cjs-app cjs-scope light cjs-portal'
    portal.setAttribute('data-theme', 'light')
    portal.setAttribute('data-react-aria-top-layer', 'true')
    document.body.appendChild(portal)
  }
  return portal
}

function Providers({ children }) {
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider locale="en-GB">
        <UNSAFE_PortalProvider getContainer={portalContainer}>
          <ConfirmProvider>
            {children}
            <ToastHost container={portalContainer} />
          </ConfirmProvider>
        </UNSAFE_PortalProvider>
      </I18nProvider>
    </QueryClientProvider>
  )
}

function slim(item) {
  if (!item) return null
  const base = { name: String(item.name || ''), category_id: Number(item.category_id) || 0, unit: item.unit || '', per_piece: !!item.per_piece, metal: item.metal ? String(item.metal) : null, praba: item.praba ?? null }
  if (item.metalRow) return { ...base, id: 0, metalRow: true }
  return { ...base, id: Number(item.id) || 0, metalRow: false }
}

function PickerHost({ store }) {
  const [props, setProps] = useState(store.props)
  useEffect(() => {
    store.set = setProps
    return () => {
      store.set = null
    }
  }, [store])
  const { value, onChange, placeholder, categoryId, isDisabled, allowCreate = true, autoFocus, hideStock, generalMetals, metalRows = true } = props
  return (
    <ItemPicker
      value={value && (value.id || value.name) ? { id: value.id || 0, name: value.name || '' } : null}
      onChange={(it) => onChange && onChange(slim(it))}
      placeholder={placeholder || 'Search inventory items'}
      categoryId={categoryId || undefined}
      isDisabled={!!isDisabled}
      allowCreate={allowCreate}
      autoFocus={!!autoFocus}
      metalRows={metalRows !== false}
      openOnFocus
      clearOnEmpty
      hideStock={!!hideStock}
      generalMetals={!!generalMetals}
    />
  )
}

function mountItemPicker(el, props = {}) {
  if (!el) return null
  const host = document.createElement('div')
  host.className = 'cjs-app cjs-scope light cjs-kit'
  host.setAttribute('data-theme', 'light')
  el.appendChild(host)
  const store = { props, set: null }
  const root = createRoot(host)
  root.render(
    <StrictMode>
      <Providers>
        <PickerHost store={store} />
      </Providers>
    </StrictMode>,
  )
  return {
    update(next) {
      store.props = { ...store.props, ...next }
      if (store.set) store.set(store.props)
    },
    unmount() {
      root.unmount()
      host.remove()
    },
  }
}

window.CJSKit = { version: 1, mountItemPicker }
window.dispatchEvent(new CustomEvent('cjs-kit-ready'))
