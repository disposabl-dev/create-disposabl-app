import { definePaymentsCatalog } from '@disposabl/kit/payments'

// Public catalog shared by checkout, store verification, and the account panel.
// Match these examples to your Autumn plans and store products before enabling payments.
export const catalog = definePaymentsCatalog({
  creditFeature: 'credits',
  plans: [
    {
      id: 'pro_monthly',
      kind: 'subscription',
      name: 'Pro',
      tagline: '1,000 credits per month',
      dollars: 10,
      credits: 1000,
    },
  ],
  topups: [
    {
      id: 'credits_500',
      kind: 'topup',
      name: 'Credit pack',
      tagline: '500 credits',
      dollars: 5,
      credits: 500,
    },
  ],
})
