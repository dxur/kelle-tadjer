import { useState } from "react";
import { Button, Card, CardHeader, Field, Input, Select, Switch, toast } from "~/components/ui";
import { useAdmin, useJsonAction } from "~/lib/admin";
import type { CourierApi } from "~/lib/couriers";

/** What the browser may know about the courier account (never the credentials themselves). */
export type CourierAccountView = {
  api: CourierApi;
  configured: boolean;
  enabled: boolean;
  autoSync: boolean;
  readyToDispatch: boolean;
  secretHint: string | null;
  tenantHint: string | null;
  tokenHint: string | null;
  keyHint: string | null;
};

const NO_SECRETS = { secretKey: "", tenantId: "", token: "", key: "" };

/**
 * ZR Express account: platform (new or legacy Procolis), write-only credentials, switches,
 * connection test, territories refresh and fee import.
 * Lives in Settings → Delivery company; every action posts to the /admin/shipments action.
 */
export function CourierSettings({ courier }: { courier: CourierAccountView }) {
  const { t } = useAdmin();
  const [secrets, setSecrets] = useState(NO_SECRETS);
  const [account, setAccount] = useState({ api: courier.api, enabled: courier.enabled, autoSync: courier.autoSync, readyToDispatch: courier.readyToDispatch });
  const save = useJsonAction({ onSuccess: () => setSecrets(NO_SECRETS) });
  const test = useJsonAction({ success: t("ship.testOk") });
  const territories = useJsonAction({ success: "", onSuccess: (d) => toast.success(t("ship.territoriesDone", { count: (d as unknown as { count?: number }).count ?? 0 })) });
  const zr = account.api === "zr";
  const secret = (field: keyof typeof NO_SECRETS, label: string, saved: string | null) => (
    <Field label={label} hint={saved ? t("ship.tokenSaved", { hint: saved }) : undefined}>
      <Input type="password" autoComplete="off" dir="ltr" value={secrets[field]} onChange={(e) => setSecrets({ ...secrets, [field]: e.target.value })} />
    </Field>
  );

  return (
    <Card className="min-w-0">
      <CardHeader title={t("ship.account")} description={t("ship.accountHint")} />
      <div className="grid gap-4 p-5">
        {!courier.configured ? <p className="text-sm font-medium text-amber-700">{t("ship.notSetUp")}</p> : null}
        <Field label={t("ship.platform")} hint={t(zr ? "ship.platformZrHint" : "ship.platformProcolisHint")}>
          <Select value={account.api} onChange={(e) => setAccount({ ...account, api: e.target.value as CourierApi })}>
            <option value="zr">{t("ship.platformZr")}</option>
            <option value="procolis">{t("ship.platformProcolis")}</option>
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {zr ? (
            <>
              {secret("secretKey", t("ship.secretKey"), courier.secretHint)}
              {secret("tenantId", t("ship.tenantId"), courier.tenantHint)}
            </>
          ) : (
            <>
              {secret("token", t("ship.token"), courier.tokenHint)}
              {secret("key", t("ship.key"), courier.keyHint)}
            </>
          )}
        </div>
        <Switch checked={account.enabled} onChange={(enabled) => setAccount({ ...account, enabled })} label={t("ship.enabled")} description={t("ship.enabledHint")} />
        <Switch checked={account.autoSync} onChange={(autoSync) => setAccount({ ...account, autoSync })} label={t("ship.autoSync")} description={t("ship.autoSyncHint")} />
        {zr ? (
          <Switch
            checked={account.readyToDispatch}
            onChange={(readyToDispatch) => setAccount({ ...account, readyToDispatch })}
            label={t("ship.readyToDispatch")}
            description={t("ship.readyToDispatchHint")}
          />
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button loading={save.busy} onClick={() => save.submit({ intent: "config", ...secrets, ...account }, "/admin/shipments")}>
            {t("ship.save")}
          </Button>
          <Button variant="secondary" loading={test.busy} disabled={!courier.configured || courier.api !== account.api} onClick={() => test.submit({ intent: "test" }, "/admin/shipments")}>
            {t("ship.test")}
          </Button>
          {zr ? (
            <Button
              variant="secondary"
              loading={territories.busy}
              disabled={!courier.configured || courier.api !== account.api}
              onClick={() => territories.submit({ intent: "territories" }, "/admin/shipments")}
            >
              {t("ship.refreshTerritories")}
            </Button>
          ) : null}
        </div>
      </div>
      <div className="border-t border-line p-5">
        <ImportRates disabled={!courier.configured} />
      </div>
    </Card>
  );
}

/** Pull ZR's fee per wilaya into the delivery prices (Settings and the Delivery prices page). */
export function ImportRates({ disabled }: { disabled?: boolean }) {
  const { t } = useAdmin();
  const [fillPrices, setFillPrices] = useState(false);
  const rates = useJsonAction({
    success: "",
    onSuccess: (d) => toast.success(t("ship.ratesImported", { count: (d as unknown as { count?: number }).count ?? 0 })),
  });
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
      <Button variant="secondary" loading={rates.busy} disabled={disabled} onClick={() => rates.submit({ intent: "import-rates", fillPrices }, "/admin/shipments")}>
        {t("ship.importRates")}
      </Button>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={fillPrices} onChange={(e) => setFillPrices(e.target.checked)} />
        {t("ship.fillPrices")}
      </label>
    </div>
  );
}
