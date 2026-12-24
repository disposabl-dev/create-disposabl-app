import { createStore } from '../generated/store'
import { usePayments } from '@disposabl/kit/client/payments'
import { catalog } from '../../../payments'
import { api } from '../../../packages/backend/convex/_generated/api'
import { Button } from './ui/button'

const store = createStore(catalog)
const { current, open, prepare, sync } = api.payments

export default function PaymentsPanel() {
  const { status, offers, storeEnabled, failed, notice, busy, refresh, buy, manage, restore } =
    usePayments({ api: { current, open, prepare, sync }, catalog, store })
  const plan = status?.plan && catalog.productFor(status.plan)

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border p-3">
      {failed ? (
        <Button variant="outline" disabled={busy} onClick={() => void refresh()}>
          Billing unavailable · Retry
        </Button>
      ) : !status ? (
        <span role="status">Loading balance…</span>
      ) : (
        <>
          <strong>
            {plan ? plan.name : 'Free'} · {Math.floor(status.credits).toLocaleString()} credits
          </strong>
          {status.plan && (
            <Button variant="outline" disabled={busy} onClick={() => void manage()}>
              Manage subscription
            </Button>
          )}
          {(!store || storeEnabled) &&
            catalog.products.map((product) => {
              if (status.plan === product.id) return null
              const price = store ? offers?.[product.id]?.price : '$' + product.dollars
              return (
                <Button key={product.id} disabled={busy} onClick={() => void buy(product)}>
                  {product.tagline}
                  {price && ' · ' + price}
                </Button>
              )
            })}
          {storeEnabled && (
            <Button variant="ghost" disabled={busy} onClick={() => void restore()}>
              Restore purchases
            </Button>
          )}
        </>
      )}
      {notice && (
        <span role="status" className="text-sm">
          {notice}
        </span>
      )}
    </div>
  )
}
