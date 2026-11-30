import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Badge, Card, EmptyState, Table, Td } from "@/components/ui";
import { formatDateTime } from "@/lib/utils";
import { revokeApiClientAction } from "@/modules/api/actions";
import { listApiClients } from "@/modules/api/api-client.service";
import { API_SCOPES } from "@/modules/iam/permissions";
import { requirePagePermission } from "@/modules/iam/session-context";
import { CreateApiClientForm } from "./create-form";

export async function generateMetadata() {
  const t = await getTranslations("api");
  return { title: t("title") };
}

export default async function ApiClientsPage() {
  const ctx = await requirePagePermission("iam.api_clients.manage");
  const t = await getTranslations("api");
  const locale = await getLocale();
  const clients = await listApiClients(ctx);
  const delegable = API_SCOPES.filter((s) => ctx.permissions.has(s));
  return (
    <>
      <Card className="mb-6">
        <h2 className="text-navy-900 mb-1 font-semibold">{t("title")}</h2>
        <p className="mb-4 text-sm text-gray-600">
          {t("intro")}{" "}
          <Link href="/api/v1/openapi.json" className="text-gold-600 hover:underline">
            OpenAPI
          </Link>
        </p>
        <CreateApiClientForm scopes={delegable} />
      </Card>
      <Card>
        {clients.length === 0 ? (
          <EmptyState title={t("empty")} />
        ) : (
          <Table head={[t("name"), t("key"), t("scopes"), t("lastUsed"), t("status"), ""]}>
            {clients.map((c) => {
              const expired = c.expiresAt !== null && c.expiresAt <= new Date();
              return (
                <tr key={c.id}>
                  <Td>{c.name}</Td>
                  <Td>
                    <code className="font-mono text-xs">mlk_{c.keyPrefix}_…</code>
                  </Td>
                  <Td>
                    <span className="font-mono text-xs">{c.scopes.join(", ")}</span>
                  </Td>
                  <Td>{c.lastUsedAt ? formatDateTime(c.lastUsedAt, locale) : "—"}</Td>
                  <Td>
                    <Badge tone={c.revokedAt || expired ? "red" : "green"}>
                      {c.revokedAt ? t("revoked") : expired ? t("expired") : t("active")}
                    </Badge>
                  </Td>
                  <Td>
                    {!c.revokedAt && (
                      <form action={revokeApiClientAction}>
                        <input type="hidden" name="id" value={c.id} />
                        <button className="text-xs text-red-700 hover:underline">{t("revoke")}</button>
                      </form>
                    )}
                  </Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
    </>
  );
}
