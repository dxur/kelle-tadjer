import type { CourierStatus } from "../../couriers";

const strip = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .trim();

/**
 * Map a courier's own status wording (French, Arabic, English slugs) onto the shared vocabulary.
 * Order matters: return wording is checked before "delivered" ("retour livré" is a return), and
 * "tentative" before generic transit words. Ported from ShippingDz / dzship (MIT).
 */
export function canonicalStatus(raw: string | number | null | undefined): CourierStatus {
  if (raw === null || raw === undefined || raw === "") return "unknown";
  const s = strip(String(raw));
  const has = (...w: string[]) => w.some((x) => s.includes(x));
  if (has("perdu", "lost", "مفقود")) return "lost";
  if (has("annul", "cancel", "supprim", "ملغ")) return "cancelled";
  if (has("retourne au vendeur", "retourne a l'expediteur", "retour recu", "retourne", "returned", "تم الإرجاع", "مرتجع")) {
    return has("en cours", "vers", "transit", "en route", "قيد") ? "return_in_transit" : "returned";
  }
  if (has("retour", "return", "إرجاع")) return "return_in_transit";
  if (has("echec", "echoue", "tentative", "injoignable", "ne repond", "refus", "absent", "failed", "attempt", "محاولة", "رفض")) return "delivery_attempted";
  if (has("livre", "delivered", "encaisse", "تم التسليم", "مسلم")) return "delivered";
  if (has("en attente", "suspendu", "bloque", "hold", "reporte", "معلق")) return has("ramassage", "pickup", "enlevement") ? "pending_pickup" : "on_hold";
  if (has("sorti en livraison", "en livraison", "en cours de livraison", "out for delivery", "خرج")) return "out_for_delivery";
  if (has("centre", "hub", "agence", "depot", "station", "مركز")) return "at_hub";
  if (has("ramasse", "recu par", "picked", "enleve", "collecte")) return "picked_up";
  if (has("expedi", "transit", "transfert", "vers", "en route", "shipped", "قيد النقل")) return "in_transit";
  if (has("pret a expedier", "en preparation", "pending", "ramassage")) return "pending_pickup";
  if (has("cree", "enregistr", "nouveau", "created", "new", "تم التسجيل")) return "created";
  return "unknown";
}

/** ZR Express (new platform) workflow state names, as returned by /workflows/search and on parcels. */
const ZR_STATES: Record<string, CourierStatus> = {
  commande_recue: "created",
  en_traitement: "created",
  appel_confirmation: "created",
  commande_confirmee: "created",
  en_preparation: "created",
  pret_a_expedier: "pending_pickup",
  confirme_au_bureau: "at_hub",
  confirme_chez_partenaire: "at_hub",
  dispatch: "in_transit",
  vers_wilaya: "in_transit",
  en_livraison: "out_for_delivery",
  sortie_en_livraison: "out_for_delivery",
  en_attente_dechange: "on_hold",
  colis_recupere: "return_in_transit",
  retour_sous_traitant: "return_in_transit",
  attente_recuperation_fournisseur: "return_in_transit",
  reinjecte_dans_stock: "returned",
  recupere_par_fournisseur: "returned",
  remboursement_reinjecte: "returned",
  livre: "delivered",
  encaisse: "delivered",
  recouvert: "delivered",
};

/**
 * Canonical status of a new-platform parcel. A failed delivery attempt is a "situation" on the
 * out-for-delivery state; an unknown state name falls back to the wording heuristics.
 */
export function zrStatus(state: string | null | undefined, situation?: string | null, isReturn?: boolean): CourierStatus {
  const key = (state ?? "").trim().toLowerCase();
  const base = ZR_STATES[key] ?? canonicalStatus(key.replace(/_/g, " "));
  if (base === "out_for_delivery" && situation && /ne_repond|injoignable|commune_erronee/.test(situation)) return "delivery_attempted";
  if (isReturn && (base === "out_for_delivery" || base === "in_transit" || base === "at_hub" || base === "delivery_attempted")) return "return_in_transit";
  return base;
}
