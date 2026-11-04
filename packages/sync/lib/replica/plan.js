/**
 * What an app's replica holds: the collections the replicator pulls, each
 * with its own cursor (01-sync-core.md section 3).
 *
 * An entry with `via` and `path` is a collection the app's claim cannot list
 * but sees through another one it can: the products a till's visible stock
 * items point at, under the stock-item policy (consumer api/core
 * src/sync/feed.js, `via`). One collection can come by several paths (a file
 * is a product's logo or one of its gallery pictures); each path is its own
 * entry and its own cursor, and the replica holds the union.
 *
 * The POS set is consumer's (D-2026-10-29-07, the read set the feed and its
 * parity run cover). Adding a collection here is the whole of adding it to the
 * till: the feed refuses (403) what the claim may not see, and the replicator
 * then marks that entry refused and carries on with the rest.
 */

const STOCK_ITEM = 'api::stock-item.stock-item';
const SALE = 'api::sale.sale';

export const PLANS = Object.freeze({
    pos: Object.freeze([
        { collection: STOCK_ITEM },
        { collection: 'api::product.product', via: STOCK_ITEM, path: 'product' },
        { collection: 'api::brand.brand', via: STOCK_ITEM, path: 'product.brands' },
        { collection: 'plugin::upload.file', via: STOCK_ITEM, path: 'product.logo' },
        { collection: 'plugin::upload.file', via: STOCK_ITEM, path: 'product.gallery' },
        { collection: 'api::purchase-item.purchase-item', via: STOCK_ITEM, path: 'purchase_item' },
        { collection: 'api::purchase.purchase', via: STOCK_ITEM, path: 'purchase_item.purchase' },
        { collection: 'api::branch.branch', via: STOCK_ITEM, path: 'branch' },
        { collection: 'api::currency.currency', via: STOCK_ITEM, path: 'branch.currency' },
        { collection: SALE },
        { collection: 'api::sale-item.sale-item', via: SALE, path: 'items' },
        { collection: 'api::sale-return.sale-return' },
        { collection: 'api::customer.customer' },
        { collection: 'api::payment.payment' },
        { collection: 'api::cash-register.cash-register' },
        { collection: 'api::cash-register-transaction.cash-register-transaction' },
    ].map(Object.freeze)),
});

/** One entry's identity: its collection and the way it is reached. */
export function entryKey({ collection, via = null, path = null }) {
    return via ? `${collection} via ${via}.${path}` : collection;
}

/** A plan by name, or a list given whole (tests). */
export function resolvePlan(plan) {
    if (!plan) return null;
    if (Array.isArray(plan)) return plan;
    const named = PLANS[plan];
    if (!named) throw new Error(`sync-core: no replica plan named "${plan}" (known: ${Object.keys(PLANS).join(', ')})`);
    return named;
}
