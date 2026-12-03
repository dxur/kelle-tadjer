# Couriers (ZR Express)

One courier, two APIs. Settings → Delivery company picks the platform; the account is stored in the settings key `courier`.

| Platform | Setting `api` | Credentials | Notes |
| --- | --- | --- | --- |
| New ZR platform (`api.zrexpress.app`) | `zr` (default) | `secretKey`, `tenantId` | Parcel ids, cancel, state history, pickup points |
| Legacy Procolis | `procolis` | `token`, `key` | No cancel; old configs with only token + key load as this |

Other settings: `enabled`, `autoSync` (cron every 30 minutes), `readyToDispatch` (default on). Secrets are write-only: an empty input keeps the stored value and the browser only sees the last 4 characters.

Code: `app/lib/server/couriers/drivers.server.ts` (drivers), `statuses.ts` (state mapping), `app/lib/server/courier.server.ts` (settings, send, sync, cancel), `app/routes/admin/shipments.tsx` (the one action every screen posts to).

## Territories

ZR wants uuids. `syncTerritories` (Settings → Refresh territories, and lazily before the first send when the table is empty) fills `courier_territories` for `zrexpress`. A ZR wilaya's `code` is the wilaya number; a code outside 1..58 is matched to `regions` by name. Communes take their parent's number. ZR serves 54 wilayas (33, 37, 50, 56 are missing: the order fails with `ship_unknown_wilaya`).

On send, the region code gives the wilaya id; the order's commune is matched to a ZR commune by normalised name, also through our `communes` table (Arabic to Latin). An unknown commune fails with `ship_unknown_commune` and up to 3 suggestions.

## Stop desk

A `desk` order needs a ZR hub (`deliveryType: pickup-point`). It is picked automatically when the wilaya has one hub, or exactly one hub is in the commune. Otherwise the order fails with `ship_pick_hub` (detail = hub names) and the courier panel on the order screen lets the agent choose one (`sendOrders(..., { hubs: { [orderId]: hubId } })`).

## Send, sync, cancel

- Send: `POST /parcels` returns only the id, then `GET /parcels/{id}` reads the tracking number. Stored: `shipments.courier_ref` (id) and `tracking`. `externalId` is the order number, or `<number>-<n+1>` when the order already had parcels (ZR requires it to be unique). Amount is the order total in DZD, at most 150,000.
- `readyToDispatch` on: the parcel is created with the state `pret_a_expedier` (id read once from the workflows endpoint), so the hub accepts it without a manual step in ZR's dashboard. Off: it stays at `commande_recue` until moved in ZR's dashboard.
- Sync: parcels with a ref are looked up by id, the others (legacy) by tracking number, each on its own API. One parcel's Refresh also stores ZR's state history in `shipment_events`. Orders move to shipped / delivered / returned through `setOrderStatus` as before.
- Cancel (`cancelShipment`, needs orders.fulfill or orders.confirm, and the order must be the agent's): deletes the parcel at ZR (refused once past the early states; ZR's message is shown), then sets `is_active = 0`, state `cancelled`, and logs an order event. Procolis parcels are only closed locally. An order is editable again only without an active parcel.

## ZR states

| ZR state | Ours |
| --- | --- |
| commande_recue, en_traitement, appel_confirmation, commande_confirmee, en_preparation | created |
| pret_a_expedier | pending_pickup |
| confirme_au_bureau, confirme_chez_partenaire | at_hub |
| dispatch, vers_wilaya | in_transit |
| en_livraison, sortie_en_livraison | out_for_delivery (delivery_attempted when the situation is ne_repond_pas_*, injoignable, commune_erronee) |
| en_attente_dechange | on_hold |
| colis_recupere, retour_sous_traitant, attente_recuperation_fournisseur | return_in_transit |
| reinjecte_dans_stock, recupere_par_fournisseur, remboursement_reinjecte | returned |
| livre, encaisse, recouvert | delivered |

## Webhooks

Not implemented: sync polls. A webhook would need a public route (for example `/api/zr-webhook`) that checks ZR's signature or a shared secret, maps the pushed parcel (id or tracking number, state) to a shipment and runs the same update as `applySync`, plus registering the URL in ZR's dashboard.
