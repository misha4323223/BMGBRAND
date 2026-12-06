import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowRight, Check, ChevronRight, Sparkles } from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { Footer } from "@/components/Footer";
import SEO from "@/components/SEO";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_MERCH_LANDINGS,
  merchLandingHref,
  resolveMerchLanding,
} from "@shared/merch-landings";

interface Props {
  slug: string;
}

export default function MerchLanding({ slug }: Props) {
  const { data: settings } = useQuery<Record<string, any>>({
    queryKey: ["/api/page-settings/merch_landings"],
  });

  const page = resolveMerchLanding(slug, settings?.pages);
  const others = DEFAULT_MERCH_LANDINGS.filter((item) => item.slug !== slug);

  if (!page) return null;

  const canonical = `https://booomerangs.ru/${page.slug}`;
  const jsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "Service",
      name: page.title,
      serviceType: "Производство мерча на заказ",
      description: page.seoDescription,
      areaServed: "RU",
      provider: {
        "@type": "Organization",
        name: "BOOOMERANGS",
        url: "https://booomerangs.ru",
        address: { "@type": "PostalAddress", addressLocality: "Тула", addressCountry: "RU" },
      },
      url: canonical,
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Главная", item: "https://booomerangs.ru" },
        { "@type": "ListItem", position: 2, name: "Мерч на заказ", item: "https://booomerangs.ru/merch-na-zakaz" },
        { "@type": "ListItem", position: 3, name: page.label, item: canonical },
      ],
    },
  ];

  return (
    <div className="min-h-screen bg-background text-foreground" data-testid={`page-merch-landing-${page.slug}`}>
      <SEO
        title={page.seoTitle}
        description={page.seoDescription}
        ogImage="/og-image.png"
        jsonLd={jsonLd}
        canonical={canonical}
      />
      <Navbar />

      {/* HERO */}
      <section className="bg-zinc-950 text-white px-4 sm:px-6 lg:px-12 pt-28 pb-14 sm:pt-32 sm:pb-20">
        <div className="max-w-6xl mx-auto">
          <nav className="flex flex-wrap items-center gap-1.5 text-[11px] sm:text-xs text-white/60 mb-8" aria-label="Хлебные крошки">
            <Link href="/" className="hover:text-white transition-colors">Главная</Link>
            <ChevronRight className="w-3 h-3" />
            <Link href="/merch-na-zakaz" className="hover:text-white transition-colors">Мерч на заказ</Link>
            <ChevronRight className="w-3 h-3" />
            <span className="text-white">{page.label}</span>
          </nav>

          <p className="text-[10px] sm:text-xs font-medium tracking-[0.35em] uppercase text-primary mb-4">
            BOOOMERANGS · мерч на заказ
          </p>
          <h1 className="text-3xl sm:text-5xl font-black uppercase tracking-tight leading-[1.05] max-w-4xl mb-5">
            {page.title}
          </h1>
          <p className="text-sm sm:text-lg text-white/80 max-w-2xl leading-relaxed mb-8">{page.subtitle}</p>

          <div className="flex flex-col sm:flex-row gap-3">
            <Button size="lg" className="uppercase tracking-wider text-xs sm:text-sm font-bold h-12 px-6" asChild>
              <Link href="/merch-na-zakaz#order-form">
                Оставить заявку <ArrowRight className="ml-2 w-4 h-4" />
              </Link>
            </Button>
            <Button
              variant="outline"
              size="lg"
              className="uppercase tracking-wider text-xs sm:text-sm h-12 px-6 border-white/30 text-white bg-transparent hover:bg-white/10 hover:text-white"
              asChild
            >
              <Link href={page.catalogHref}>{page.catalogLabel}</Link>
            </Button>
          </div>
        </div>
      </section>

      {/* INTRO + HIGHLIGHTS */}
      <section className="py-14 sm:py-20 px-4 sm:px-6 lg:px-12 bg-background">
        <div className="max-w-6xl mx-auto grid lg:grid-cols-[1.1fr_1fr] gap-10 lg:gap-16 items-start">
          <div>
            <p className="text-xs font-medium tracking-[0.3em] uppercase text-primary mb-3">О направлении</p>
            <p className="text-base sm:text-lg leading-relaxed text-foreground/80">{page.intro}</p>
          </div>
          <ul className="space-y-3">
            {page.highlights.map((item) => (
              <li key={item} className="flex gap-3 rounded-xl border border-border p-4">
                <Check className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                <span className="text-sm leading-snug">{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* CONTENT SECTIONS */}
      <section className="pb-14 sm:pb-20 px-4 sm:px-6 lg:px-12 bg-background">
        <div className="max-w-6xl mx-auto grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {page.sections.map((section) => (
            <article key={section.heading} className="rounded-2xl border border-border p-5 sm:p-6 bg-card/40">
              <h2 className="text-base sm:text-lg font-black uppercase tracking-tight mb-2">{section.heading}</h2>
              <p className="text-sm text-muted-foreground leading-relaxed">{section.text}</p>
            </article>
          ))}
        </div>
      </section>

      {/* OTHER DIRECTIONS */}
      <section className="py-14 sm:py-20 px-4 sm:px-6 lg:px-12 bg-zinc-950 text-white">
        <div className="max-w-6xl mx-auto">
          <p className="text-xs font-medium tracking-[0.3em] uppercase text-primary mb-3">Направления</p>
          <h2 className="text-2xl sm:text-3xl font-black uppercase tracking-tight mb-8">Другие страницы мерча</h2>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {others.map((item) => (
              <Link
                key={item.slug}
                href={merchLandingHref(item.slug)}
                className="group flex flex-col gap-1 rounded-xl border border-white/15 p-4 hover:border-primary/60 hover:bg-white/5 transition-colors"
              >
                <span className="text-sm font-bold leading-snug group-hover:text-primary transition-colors">{item.label}</span>
                <span className="text-[11px] text-white/60 leading-snug line-clamp-2">{item.subtitle}</span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="py-14 sm:py-20 px-4 sm:px-6 lg:px-12 bg-background">
        <div className="max-w-6xl mx-auto rounded-2xl border border-border p-6 sm:p-10 flex flex-col sm:flex-row sm:items-center gap-6">
          <div className="flex-1">
            <p className="text-xs font-medium tracking-[0.3em] uppercase text-primary mb-2">Заявка</p>
            <h2 className="text-xl sm:text-2xl font-black uppercase tracking-tight mb-2">
              Рассчитаем тираж и стоимость
            </h2>
            <p className="text-sm text-muted-foreground">
              Расскажите про продукт и количество — менеджер ответит в течение 24 часов.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2 shrink-0">
            <Button size="lg" className="uppercase tracking-wider text-xs font-bold h-11" asChild>
              <Link href="/merch-na-zakaz#order-form">Оставить заявку</Link>
            </Button>
            <Button size="lg" variant="outline" className="uppercase tracking-wider text-xs h-11" asChild>
              <Link href="/products/merch">
                <Sparkles className="mr-2 w-4 h-4" /> Каталог мерча
              </Link>
            </Button>
          </div>
        </div>
      </section>

      <Footer />
    </div>
  );
}
