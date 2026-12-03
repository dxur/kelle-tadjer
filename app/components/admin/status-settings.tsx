import { Eye, EyeOff, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button, Card, CardHeader, IconButton, Input, Select } from "~/components/ui";
import { useAdmin, useJsonAction } from "~/lib/admin";
import { ORDER_STAGES, statusKeyFrom, STATUS_TONES, type OrderStage, type StatusDef, type StatusTone } from "~/lib/order-status";
import { cn } from "~/lib/utils";

const DOT: Record<StatusTone, string> = {
  gray: "bg-slate-400",
  blue: "bg-blue-500",
  violet: "bg-violet-500",
  amber: "bg-amber-500",
  cyan: "bg-cyan-500",
  green: "bg-emerald-500",
  orange: "bg-orange-500",
  red: "bg-red-500",
};

const nextTone = (t: StatusTone) => STATUS_TONES[(STATUS_TONES.indexOf(t) + 1) % STATUS_TONES.length];

/**
 * Settings → Statuses. One list grouped by stage: rename in place, click the dot to change colour,
 * hide or delete, add a status to a stage. Saves on its own (intent `save-statuses` on the settings route).
 * Names are edited in the admin's language; other languages keep what they had (built-ins fall back
 * to their translated default).
 */
export function StatusSettings({ statuses }: { statuses: StatusDef[] }) {
  const { t, locale } = useAdmin();
  const [list, setList] = useState(statuses);
  const [saved, setSaved] = useState(statuses);
  const [draft, setDraft] = useState({ name: "", stage: "new" as OrderStage });
  const save = useJsonAction({ success: t("statuses.saved"), onSuccess: () => setSaved(list) });
  const dirty = JSON.stringify(list) !== JSON.stringify(saved);

  const patch = (key: string, p: Partial<StatusDef>) => setList((l) => l.map((s) => (s.key === key ? { ...s, ...p } : s)));
  const add = () => {
    const name = draft.name.trim();
    if (!name) return;
    const key = statusKeyFrom(name, list.map((s) => s.key));
    setList((l) => [...l, { key, stage: draft.stage, label: { [locale]: name }, tone: "gray", builtin: false, hidden: false }]);
    setDraft({ ...draft, name: "" });
  };

  return (
    <Card className="min-w-0">
      <CardHeader
        title={t("statuses.title")}
        description={t("statuses.description")}
        actions={
          <Button disabled={!dirty} loading={save.busy} onClick={() => save.submit({ intent: "save-statuses", statuses: list })}>
            {t("common.save")}
          </Button>
        }
      />
      <div className="divide-y divide-line">
        {ORDER_STAGES.map((stage) => (
          <section key={stage} className="px-5 py-3">
            <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">{t(`status.${stage}`)}</h3>
            <ul className="grid gap-1.5">
              {list
                .filter((s) => s.stage === stage)
                .map((s) => (
                  <li key={s.key} className={cn("flex items-center gap-2", s.hidden && "opacity-50")}>
                    <button
                      type="button"
                      title={t("statuses.tone")}
                      aria-label={t("statuses.tone")}
                      onClick={() => patch(s.key, { tone: nextTone(s.tone) })}
                      className={cn("size-5 shrink-0 rounded-full ring-2 ring-white ring-offset-1 ring-offset-line", DOT[s.tone])}
                    />
                    <Input
                      className="h-9"
                      value={s.label[locale] ?? ""}
                      placeholder={s.builtin ? t(`status.${s.key}` as never) : ""}
                      onChange={(e) => patch(s.key, { label: { ...s.label, [locale]: e.target.value } })}
                    />
                    {s.key === s.stage ? (
                      // the stage's own status: the courier sync relies on it, never hidden or deleted
                      <span className="size-9 shrink-0" title={t("statuses.default")} />
                    ) : s.builtin ? (
                      <IconButton label={s.hidden ? t("statuses.show") : t("statuses.hide")} onClick={() => patch(s.key, { hidden: !s.hidden })}>
                        {s.hidden ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                      </IconButton>
                    ) : (
                      <IconButton
                        label={t("common.delete")}
                        className="text-red-600"
                        onClick={() => confirm(t("statuses.deleteConfirm")) && setList((l) => l.filter((x) => x.key !== s.key))}
                      >
                        <Trash2 className="size-4" />
                      </IconButton>
                    )}
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
      <form
        className="flex flex-wrap gap-2 border-t border-line px-5 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Input className="min-w-40 flex-1" value={draft.name} placeholder={t("statuses.newPlaceholder")} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        <Select className="w-auto" aria-label={t("statuses.stageLabel")} value={draft.stage} onChange={(e) => setDraft({ ...draft, stage: e.target.value as OrderStage })}>
          {ORDER_STAGES.map((st) => (
            <option key={st} value={st}>
              {t(`status.${st}`)}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="secondary" disabled={!draft.name.trim()}>
          <Plus className="size-4" /> {t("statuses.add")}
        </Button>
      </form>
    </Card>
  );
}
