package dev.one.modules

import com.android.billingclient.api.*
import com.android.billingclient.api.BillingClient.BillingResponseCode
import com.android.billingclient.api.BillingClient.ProductType
import com.android.billingclient.api.Purchase.PurchaseState
import dev.onejs.one.app.OneAppContext
import dev.onejs.one.source.OneModule
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class PlayReceipt(val productId: String, val token: String, val pending: Boolean)

private fun BillingResult.ensureSuccess() {
    check(responseCode == BillingResponseCode.OK) { debugMessage.ifBlank { "Play Billing error $responseCode" } }
}

private fun receipts(purchases: List<Purchase>): List<PlayReceipt> =
    purchases.mapNotNull { p ->
        val id = p.products.singleOrNull() ?: return@mapNotNull null
        when (p.purchaseState) {
            PurchaseState.PURCHASED -> PlayReceipt(id, p.purchaseToken, false)
            PurchaseState.PENDING -> PlayReceipt(id, "", true)
            else -> null
        }
    }

private suspend fun BillingClient.products(ids: List<String>, type: String): List<ProductDetails> =
    if (ids.isEmpty()) emptyList()
    else suspendCancellableCoroutine { cont ->
        val list = ids.map { QueryProductDetailsParams.Product.newBuilder().setProductId(it).setProductType(type).build() }
        queryProductDetailsAsync(QueryProductDetailsParams.newBuilder().setProductList(list).build()) { res, details ->
            cont.resumeWith(runCatching { res.ensureSuccess(); details.productDetailsList })
        }
    }

private suspend fun BillingClient.owned(type: String): List<PlayReceipt> =
    suspendCancellableCoroutine { cont ->
        queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(type).build()) { res, items ->
            cont.resumeWith(runCatching { res.ensureSuccess(); receipts(items) })
        }
    }

private fun ProductDetails.offer(basePlanId: String? = null): Pair<String, String?>? {
    if (productType == ProductType.INAPP) return oneTimePurchaseOfferDetails?.let { it.formattedPrice to it.offerToken }
    val expected = basePlanId?.ifBlank { null } ?: "monthly"
    val plan = subscriptionOfferDetails?.firstOrNull { it.basePlanId == expected && it.offerId == null } ?: return null
    return plan.pricingPhases.pricingPhaseList.last().formattedPrice to plan.offerToken
}

object PlayBilling : OneModule {
    private var client: BillingClient? = null
    private val connecting = Mutex()
    private var emit: ((String, List<PlayReceipt>) -> Unit)? = null

    fun onUpdate(listener: (String, List<PlayReceipt>) -> Unit) { emit = listener }

    private suspend fun connect(): BillingClient = connecting.withLock {
        client?.let { return@withLock it }
        val billing = BillingClient.newBuilder(OneAppContext.applicationContext)
            .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
            .enableAutoServiceReconnection()
            .setListener { res, purchases ->
                when (res.responseCode) {
                    BillingResponseCode.OK -> emit?.invoke("purchased", receipts(purchases.orEmpty()))
                    BillingResponseCode.USER_CANCELED -> emit?.invoke("cancelled", emptyList())
                    else -> emit?.invoke("failed", emptyList())
                }
            }.build()
        try {
            withTimeout(15000L) {
                suspendCancellableCoroutine<Unit> { cont ->
                    billing.startConnection(object : BillingClientStateListener {
                        override fun onBillingServiceDisconnected() {}
                        override fun onBillingSetupFinished(res: BillingResult) { cont.resumeWith(runCatching { res.ensureSuccess() }) }
                    })
                }
            }
            client = billing
            billing
        } catch (err: Throwable) {
            billing.endConnection()
            throw err
        }
    }

    suspend fun prices(plans: List<String>, basePlanIds: List<String>, topups: List<String>): Map<String, String> =
        withContext(Dispatchers.Main.immediate) {
            val billing = connect()
            val expectedBase = plans.mapIndexed { i, id -> id to (basePlanIds.getOrNull(i) ?: "monthly") }.toMap()
            val subs = billing.products(plans, ProductType.SUBS).mapNotNull { it.offer(expectedBase[it.productId])?.let { o -> it.productId to o.first } }
            val inapp = billing.products(topups, ProductType.INAPP).mapNotNull { it.offer(null)?.let { o -> it.productId to o.first } }
            (subs + inapp).toMap()
        }

    suspend fun restore(): List<PlayReceipt> = withContext(Dispatchers.Main.immediate) {
        val billing = connect()
        billing.owned(ProductType.SUBS) + billing.owned(ProductType.INAPP)
    }

    suspend fun buy(id: String, subscription: Boolean, basePlanId: String, price: String, account: String): Unit =
        withContext(Dispatchers.Main.immediate) {
            val billing = connect()
            val item = billing.products(listOf(id), if (subscription) ProductType.SUBS else ProductType.INAPP).single { it.productId == id }
            val offer = requireNotNull(item.offer(if (subscription) basePlanId else null))
            check(offer.first == price) { "Price changed" }
            val product = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(item)
            offer.second?.let { product.setOfferToken(it) }
            val params = BillingFlowParams.newBuilder().setObfuscatedAccountId(account).setProductDetailsParamsList(listOf(product.build())).build()
            val activity = requireNotNull(OneAppContext.currentActivity)
            check(!activity.isFinishing && !activity.isDestroyed)
            billing.launchBillingFlow(activity, params).ensureSuccess()
        }

    suspend fun disconnect(): Unit = withContext(Dispatchers.Main.immediate) {
        emit = null
        connecting.withLock { client?.endConnection(); client = null }
    }
}
