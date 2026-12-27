import {
  PaymentsPanel as KitPaymentsPanel,
  type PaymentsPanelProps,
} from '@disposabl/kit/client/payments/ui'
import { api } from '../../../packages/backend/convex/_generated/api'
import { catalog } from '../../../payments'
import { createStore } from '../generated/store'

const store = createStore(catalog)

export default function PaymentsPanel(
  props: Omit<PaymentsPanelProps, 'api' | 'catalog' | 'store' | 'providersQuery'>,
) {
  return (
    <KitPaymentsPanel
      api={api.payments}
      catalog={catalog}
      store={store}
      providersQuery={api.auth.providers}
      {...props}
    />
  )
}
