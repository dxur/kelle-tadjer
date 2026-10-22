import type { Locale } from "./i18n";
import type { Block, BlockType } from "./types";

const id = () => Math.random().toString(36).slice(2, 10);

type Copy = Record<string, string>;
const COPY: Record<Locale, Copy> = {
  ar: {
    heroTitle: "عنوان العرض هنا",
    heroSub: "وصف قصير يقنع الزبون في سطر واحد",
    cta: "اطلب الآن — الدفع عند الاستلام",
    featuresTitle: "لماذا تختارنا؟",
    f1: "الدفع عند الاستلام",
    f2: "توصيل لـ 58 ولاية",
    f3: "ضمان الجودة",
    reviewsTitle: "آراء زبائننا",
    r1: "منتج ممتاز ووصلني في يومين. أنصح به!",
    faqTitle: "أسئلة شائعة",
    q1: "كم يستغرق التوصيل؟",
    a1: "من 24 إلى 72 ساعة حسب الولاية.",
    q2: "هل يمكنني فحص المنتج قبل الدفع؟",
    a2: "نعم، تدفع فقط بعد استلام المنتج.",
    formTitle: "املأ الاستمارة وسنتصل بك لتأكيد الطلب",
    button: "تأكيد الطلب",
    o1: "قطعة واحدة",
    o2: "قطعتان",
    o3: "3 قطع",
    best: "الأكثر طلباً",
    countdown: "العرض ينتهي خلال",
    thanks: "شكراً لك! سنتصل بك قريباً لتأكيد طلبك.",
  },
  fr: {
    heroTitle: "Titre de l'offre",
    heroSub: "Une phrase courte qui convainc",
    cta: "Commander — paiement à la livraison",
    featuresTitle: "Pourquoi nous choisir ?",
    f1: "Paiement à la livraison",
    f2: "Livraison 58 wilayas",
    f3: "Qualité garantie",
    reviewsTitle: "Avis clients",
    r1: "Excellent produit, reçu en 2 jours. Je recommande !",
    faqTitle: "Questions fréquentes",
    q1: "Quel est le délai de livraison ?",
    a1: "De 24 à 72h selon la wilaya.",
    q2: "Puis-je vérifier avant de payer ?",
    a2: "Oui, vous payez uniquement à la réception.",
    formTitle: "Remplissez le formulaire, nous vous appelons pour confirmer",
    button: "Confirmer la commande",
    o1: "1 pièce",
    o2: "2 pièces",
    o3: "3 pièces",
    best: "Le plus choisi",
    countdown: "L'offre se termine dans",
    thanks: "Merci ! Nous vous appellerons bientôt pour confirmer.",
  },
  en: {
    heroTitle: "Your offer headline",
    heroSub: "One short sentence that convinces",
    cta: "Order now — cash on delivery",
    featuresTitle: "Why choose us?",
    f1: "Cash on delivery",
    f2: "Nationwide delivery",
    f3: "Quality guaranteed",
    reviewsTitle: "Customer reviews",
    r1: "Great product, arrived in 2 days. Recommended!",
    faqTitle: "FAQ",
    q1: "How long is delivery?",
    a1: "24 to 72 hours depending on the region.",
    q2: "Can I check before paying?",
    a2: "Yes, you only pay on delivery.",
    formTitle: "Fill the form and we'll call you to confirm",
    button: "Confirm order",
    o1: "1 piece",
    o2: "2 pieces",
    o3: "3 pieces",
    best: "Most popular",
    countdown: "Offer ends in",
    thanks: "Thank you! We'll call you shortly to confirm.",
  },
};

export function newBlock(type: BlockType, locale: Locale, price = 0): Block {
  const c = COPY[locale];
  switch (type) {
    case "hero":
      return { id: id(), type, title: c.heroTitle, subtitle: c.heroSub, imageUrl: "", ctaLabel: c.cta };
    case "image":
      return { id: id(), type, url: "", alt: "" };
    case "gallery":
      return { id: id(), type, images: [] };
    case "text":
      return { id: id(), type, title: "", body: "", align: "center" };
    case "features":
      return {
        id: id(),
        type,
        title: c.featuresTitle,
        items: [
          { icon: "cash", title: c.f1, text: "" },
          { icon: "truck", title: c.f2, text: "" },
          { icon: "shield", title: c.f3, text: "" },
        ],
      };
    case "reviews":
      return { id: id(), type, title: c.reviewsTitle, items: [{ name: "Amina", text: c.r1, rating: 5 }] };
    case "faq":
      return {
        id: id(),
        type,
        title: c.faqTitle,
        items: [
          { q: c.q1, a: c.a1 },
          { q: c.q2, a: c.a2 },
        ],
      };
    case "countdown":
      return { id: id(), type, title: c.countdown, minutes: 30 };
    case "video":
      return { id: id(), type, url: "" };
    case "order_form":
      return {
        id: id(),
        type,
        title: c.formTitle,
        buttonLabel: c.button,
        showOptions: true,
        thankYou: c.thanks,
        offers: price
          ? [
              { qty: 1, price, label: c.o1 },
              { qty: 2, price: Math.round((price * 2 * 0.9) / 10000) * 10000, label: c.o2, badge: c.best },
              { qty: 3, price: Math.round((price * 3 * 0.85) / 10000) * 10000, label: c.o3 },
            ]
          : [],
      };
    case "cta":
      return { id: id(), type, label: c.cta, sticky: true };
    case "html":
      return { id: id(), type, html: "" };
    case "spacer":
      return { id: id(), type, size: 24 };
  }
}

/** Default COD landing page layout. */
export function defaultBlocks(locale: Locale, price: number): Block[] {
  return (["hero", "features", "gallery", "countdown", "order_form", "reviews", "faq", "cta"] as BlockType[]).map((t) => newBlock(t, locale, price));
}

export const BLOCK_TYPES: BlockType[] = ["hero", "image", "gallery", "text", "features", "reviews", "faq", "countdown", "video", "order_form", "cta", "html", "spacer"];
