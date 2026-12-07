import type { Permission } from "@/modules/iam/permissions";

export type ModuleEntry = {
  code: string;
  key: string;
  href?: string;
  permission?: Permission;
  phase: number;
  status: "active" | "planned";
};

/** Navegação por módulos (monólito modular). Módulos "planned" aparecem como "Em breve". */
export const MODULES: ModuleEntry[] = [
  { code: "IAM", key: "team", href: "/app/team", permission: "iam.members.read", phase: 1, status: "active" },
  {
    code: "ORG",
    key: "organization",
    href: "/app/organization",
    permission: "org.profile.read",
    phase: 1,
    status: "active",
  },
  { code: "AUD", key: "audit", href: "/app/audit", permission: "audit.read", phase: 1, status: "active" },
  {
    code: "FX",
    key: "exchangeRates",
    href: "/app/exchange-rates",
    permission: "exchange_rates.read",
    phase: 1,
    status: "active",
  },
  {
    code: "PRT",
    key: "partners",
    href: "/app/partners",
    permission: "mkt.partners.read",
    phase: 2,
    status: "active",
  },
  {
    code: "LEI",
    key: "auctions",
    href: "/app/auctions",
    permission: "mkt.auctions.read",
    phase: 2,
    status: "active",
  },
  {
    code: "MKT",
    key: "marketplace",
    href: "/app/marketplace",
    permission: "mkt.bids.read",
    phase: 2,
    status: "active",
  },
  {
    code: "ODF",
    key: "freight",
    href: "/app/freight",
    permission: "odf.requests.read",
    phase: 2,
    status: "active",
  },
  {
    code: "FLT",
    key: "fleet",
    href: "/app/fleet",
    permission: "odf.fleet.manage",
    phase: 2,
    status: "active",
  },
  {
    code: "TEL",
    key: "telemetry",
    href: "/app/telemetry",
    permission: "tel.devices.read",
    phase: 3,
    status: "active",
  },
  {
    code: "DRV",
    key: "driver",
    href: "/app/driver",
    permission: "odf.driver",
    phase: 2,
    status: "active",
  },
  {
    code: "OPS",
    key: "operations",
    href: "/app/operations",
    permission: "tms.operations.read",
    phase: 2,
    status: "active",
  },
  {
    code: "SHP",
    key: "shipments",
    href: "/app/shipments",
    permission: "tms.shipments.read",
    phase: 2,
    status: "active",
  },
  { code: "TRK", key: "tracking", href: "/app/tracking", permission: "trk.events.read", phase: 2, status: "active" },
  {
    code: "INC",
    key: "incidents",
    href: "/app/incidents",
    permission: "incidents.read",
    phase: 2,
    status: "active",
  },
  {
    code: "DMS",
    key: "documents",
    href: "/app/documents",
    permission: "dms.documents.read",
    phase: 2,
    status: "active",
  },
  { code: "TMS", key: "transport", permission: "tms.shipments.read", phase: 2, status: "planned" },
  { code: "SUP", key: "procurement", permission: "sup.procurement.read", phase: 3, status: "planned" },
  {
    code: "FIN",
    key: "finance",
    href: "/app/finance",
    permission: "fin.ledger.read",
    phase: 3,
    status: "active",
  },
];
