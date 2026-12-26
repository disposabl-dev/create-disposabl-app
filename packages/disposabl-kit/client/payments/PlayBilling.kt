package dev.one.modules

import dev.onejs.one.app.OneAppContext
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClient.BillingResponseCode
import com.android.billingclient.api.BillingClient.ProductType
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.Purchase.PurchaseState
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import dev.onejs.one.source.OneModule
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

data class PlayReceipt(val productId: String, val token: String, val pending: Boolean)

private fun BillingResult.ensureSuccess() {
    check(responseCode == BillingResponseCode.OK) { debugMessage.ifBlank { "Play Billing error $responseCode" } }
}

private fun receipts(purchases: List<Purchase>): List<PlayReceipt> =
    purchases.mapNotNull { purchase ->
        val id = purchase.products.singleOrNull() ?: return@mapNotNull null
        when (purchase.purchaseState) {
            PurchaseState.PURCHASED -> PlayReceipt(id, purchase.purchaseToken, false)
            PurchaseState.PENDING -> PlayReceipt(id, "", true)
            else -> null
        }
    }

private suspend fun BillingClient.products(ids: List<String>, type: String): List<ProductDetails> =
    if (ids.isEmpty()) emptyList()
    else suspendCancellableCoroutine { continuation ->
        val products = ids.map {
            QueryProductDetailsParams.Product.newBuilder().setProductId(it).setProductType(type).build()
        }
        queryProductDetailsAsync(QueryProductDetailsParams.newBuilder().setProductList(products).build()) { result, details ->
            continuation.resumeWith(runCatching { result.ensureSuccess(); details.productDetailsList })
        }
    }

private suspend fun BillingClient.owned(type: String): List<PlayReceipt> =
    suspendCancellableCoroutine { continuation ->
        queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(type).build()) { result, items ->
            continuation.resumeWith(runCatching { result.ensureSuccess(); receipts(items) })
        }
    }

// Show the exact requested subscription base plan (without falling back to a
// mismatched billing period) or the default one-time purchase option.
private fun ProductDetails.offer(basePlanId: String? = null): Pair<String, String?>? {
    if (productType == ProductType.INAPP) {
        return oneTimePurchaseOfferDetails?.let { it.formattedPrice to it.offerToken }
    }
    val expected = basePlanId?.ifBlank { null } ?: "monthly"
    val plan = subscriptionOfferDetails?.firstOrNull { it.basePlanId == expected && it.offerId == null }
        ?: return null
    return plan.pricingPhases.pricingPhaseList.last().formattedPrice to plan.offerToken
}

object PlayBilling : OneModule {
    private var client: BillingClient? = null
    private val connecting = Mutex()
    private var emit: ((String, List<PlayReceipt>) -> Unit)? = null

    fun onUpdate(listener: (String, List<PlayReceipt>) -> Unit) {
        emit = listener
    }

    private suspend fun connect(): BillingClient = connecting.withLock {
        client?.let { return@withLock it }
        val billing = BillingClient.newBuilder(OneAppContext.applicationContext)
            .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
            .enableAutoServiceReconnection()
            .setListener { result, purchases ->
                when (result.responseCode) {
                    BillingResponseCode.OK -> emit?.invoke("purchased", receipts(purchases.orEmpty()))
                    BillingResponseCode.USER_CANCELED -> emit?.invoke("cancelled", emptyList())
                    else -> emit?.invoke("failed", emptyList())
                }
            }.build()
        try {
            withTimeout(15000L) {
                suspendCancellableCoroutine<Unit> { continuation ->
                    billing.startConnection(object : BillingClientStateListener {
                        override fun onBillingServiceDisconnected() {} // Auto-reconnect on the next call.
                        override fun onBillingSetupFinished(result: BillingResult) {
                            continuation.resumeWith(runCatching { result.ensureSuccess() })
                        }
                    })
                }
            }
            client = billing
            billing
        } catch (error: Throwable) {
            billing.endConnection()
            throw error
        }
    }

    suspend fun prices(
        plans: List<String>,
        basePlanIds: List<String>,
        topups: List<String>,
    ): Map<String, String> =
        withContext(Dispatchers.Main.immediate) {
            val billing = connect()
            val expectedBasePlans = plans.mapIndexed { index, id ->
                id to (basePlanIds.getOrNull(index) ?: "monthly")
            }.toMap()
            val subItems = billing.products(plans, ProductType.SUBS)
            val topupItems = billing.products(topups, ProductType.INAPP)
            val subPrices = subItems.mapNotNull { item ->
                item.offer(expectedBasePlans[item.productId])?.let { item.productId to it.first }
            }
            val topupPrices = topupItems.mapNotNull { item ->
                item.offer(null)?.let { item.productId to it.first }
            }
            (subPrices + topupPrices).toMap()
        }

    suspend fun restore(): List<PlayReceipt> = withContext(Dispatchers.Main.immediate) {
        val billing = connect()
        billing.owned(ProductType.SUBS) + billing.owned(ProductType.INAPP)
    }

    suspend fun buy(
        id: String,
        subscription: Boolean,
        basePlanId: String,
        price: String,
        account: String,
    ): Unit =
        withContext(Dispatchers.Main.immediate) {
            val billing = connect()
            val type = if (subscription) ProductType.SUBS else ProductType.INAPP
            // Play offer tokens can expire. Re-query immediately before checkout.
            val item = billing.products(listOf(id), type).single { it.productId == id }
            val offer = requireNotNull(item.offer(if (subscription) basePlanId else null))
            check(offer.first == price) { "Price changed" }
            val product = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(item)
            offer.second?.let { product.setOfferToken(it) }
            val params = BillingFlowParams.newBuilder().setObfuscatedAccountId(account)
                .setProductDetailsParamsList(listOf(product.build())).build()
            val activity = requireNotNull(OneAppContext.currentActivity)
            check(!activity.isFinishing && !activity.isDestroyed)
            billing.launchBillingFlow(activity, params).ensureSuccess()
        }

    suspend fun disconnect(): Unit = withContext(Dispatchers.Main.immediate) {
        emit = null
        connecting.withLock {
            client?.endConnection()
            client = null
        }
    }
}
