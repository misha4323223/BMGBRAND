import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowUpRight, Loader2, Plus, Save, Trash2 } from "lucide-react";
import { queryClient } from "@/lib/queryClient";
import { adminFetch } from "@/lib/admin-fetch";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  DEFAULT_MERCH_LANDINGS,
  MERCH_LANDING_SLUGS,
  resolveMerchLandings,
  type MerchLandingPage,
} from "@shared/merch-landings";

// Отдельный модуль админки: посадочные страницы мерча.
// Данные лежат в page_settings("merch_landings").pages.items.
export function MerchLandingsEditor({ apiKey }: { apiKey: string }) {
  const { toast } = useToast();
  const { data, isLoading } = useQuery<Record<string, any>>({
    queryKey: ["/api/page-settings/merch_landings"],
    queryFn: async () => {
      const res = await fetch("/api/page-settings/merch_landings");
      if (!res.ok) return {};
      return res.json();
    },
  });

  const [pages, setPages] = useState<MerchLandingPage[]>(DEFAULT_MERCH_LANDINGS);
  const [selectedSlug, setSelectedSlug] = useState<string>(MERCH_LANDING_SLUGS[0]);
  const [initialized, setInitialized] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isLoading || initialized) return;
    setPages(resolveMerchLandings(data?.pages));
    setInitialized(true);
  }, [data, isLoading, initialized]);

  const page = pages.find((item) => item.slug === selectedSlug) ?? pages[0];

  const updatePage = (patch: Partial<MerchLandingPage>) => {
    setPages((prev) => prev.map((item) => (item.slug === page.slug ? { ...item, ...patch } : item)));
  };

  const updateSection = (index: number, patch: Partial<{ heading: string; text: string }>) => {
    updatePage({
      sections: page.sections.map((section, i) => (i === index ? { ...section, ...patch } : section)),
    });
  };

  const save = async () => {
    setSaving(true);
    try {
      await adminFetch("/api/admin/page-settings/merch_landings/pages", apiKey, {
        method: "POST",
        body: JSON.stringify({ items: pages }),
      });
      await queryClient.invalidateQueries({ queryKey: ["/api/page-settings/merch_landings"] });
      toast({ title: "Сохранено", description: "Посадочные страницы мерча обновлены." });
    } catch (err: any) {
      toast({ title: "Ошибка сохранения", description: err?.message || "Попробуйте ещё раз", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold">Страницы мерча на заказ</h2>
          <p className="text-sm text-muted-foreground">
            Отдельные посадочные страницы направлений. Ссылки на них — на /merch-na-zakaz и в блоке «Другие страницы мерча».
          </p>
        </div>
        <Button onClick={save} disabled={saving || isLoading} data-testid="button-save-merch-landings">
          {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Save className="w-4 h-4 mr-2" />}
          Сохранить все страницы
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        {pages.map((item) => (
          <Button
            key={item.slug}
            size="sm"
            variant={item.slug === page.slug ? "secondary" : "outline"}
            onClick={() => setSelectedSlug(item.slug)}
          >
            {item.label}
          </Button>
        ))}
      </div>

      {isLoading && !initialized ? (
        <div className="py-10 text-center text-sm text-muted-foreground">
          <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2" /> Загружаем настройки…
        </div>
      ) : (
        <div className="rounded-lg border p-4 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="text-sm">
              <span className="text-muted-foreground">URL: </span>
              <Link href={`/${page.slug}`} target="_blank" className="font-mono underline inline-flex items-center gap-1">
                /{page.slug} <ArrowUpRight className="w-3 h-3" />
              </Link>
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Короткое имя (карточки и меню)</Label>
              <Input value={page.label} onChange={(e) => updatePage({ label: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label>Подпись кнопки каталога</Label>
              <Input value={page.catalogLabel} onChange={(e) => updatePage({ catalogLabel: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label>Ссылка кнопки каталога</Label>
              <Input value={page.catalogHref} onChange={(e) => updatePage({ catalogHref: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label>Заголовок H1</Label>
              <Input value={page.title} onChange={(e) => updatePage({ title: e.target.value })} />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Подзаголовок в шапке</Label>
            <Textarea rows={2} value={page.subtitle} onChange={(e) => updatePage({ subtitle: e.target.value })} />
          </div>

          <div className="space-y-1.5">
            <Label>Вступительный текст</Label>
            <Textarea rows={4} value={page.intro} onChange={(e) => updatePage({ intro: e.target.value })} />
          </div>

          <div className="space-y-1.5">
            <Label>Преимущества — по одному в строке</Label>
            <Textarea
              rows={5}
              value={page.highlights.join("\n")}
              onChange={(e) => updatePage({ highlights: e.target.value.split("\n") })}
              onBlur={(e) => updatePage({ highlights: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean) })}
            />
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>SEO title</Label>
              <Input value={page.seoTitle} onChange={(e) => updatePage({ seoTitle: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label>SEO description</Label>
              <Textarea rows={2} value={page.seoDescription} onChange={(e) => updatePage({ seoDescription: e.target.value })} />
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <Label>Текстовые блоки</Label>
              <Button
                size="sm"
                variant="outline"
                onClick={() => updatePage({ sections: [...page.sections, { heading: "Новый блок", text: "" }] })}
              >
                <Plus className="w-4 h-4 mr-1" /> Добавить блок
              </Button>
            </div>
            {page.sections.map((section, index) => (
              <div key={index} className="rounded-md border p-3 space-y-2">
                <div className="flex gap-2">
                  <Input
                    value={section.heading}
                    onChange={(e) => updateSection(index, { heading: e.target.value })}
                    placeholder="Заголовок блока"
                  />
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => updatePage({ sections: page.sections.filter((_, i) => i !== index) })}
                    title="Удалить блок"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
                <Textarea
                  rows={3}
                  value={section.text}
                  onChange={(e) => updateSection(index, { text: e.target.value })}
                  placeholder="Текст блока"
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
