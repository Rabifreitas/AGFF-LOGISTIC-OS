/**
 * Catálogo de permissões e matriz dos 11 perfis da especificação.
 * Fonte de verdade em código; o seed sincroniza estas definições para as
 * tabelas roles / permissions / role_permissions. Verificação sempre no servidor.
 */

export const PERMISSIONS = {
  // Plataforma (operador AGFF)
  "platform.access": "Aceder ao painel de administração da plataforma",
  "platform.organizations.read": "Ver todas as organizações",
  "platform.organizations.approve": "Aprovar/rejeitar registos de empresas",
  "platform.organizations.suspend": "Suspender/reactivar empresas",
  "platform.users.read": "Ver todos os utilizadores",
  "platform.users.lock": "Bloquear/desbloquear contas de utilizador",
  "platform.audit.read": "Ver audit log global",
  "platform.exchange_rates.manage": "Gerir taxas de câmbio de referência",
  "platform.providers.verify": "Verificar/suspender prestadores do marketplace",
  "platform.freight_tariffs.manage": "Gerir a tabela de preços do frete imediato",
  "platform.finance.manage": "Gerir o razão financeiro da plataforma (cobranças, estornos, parceiros comerciais)",

  // ORG (Módulo 02)
  "org.profile.read": "Ver dados da empresa",
  "org.profile.update": "Editar dados fiscais, endereços, contactos e representantes",
  "org.departments.manage": "Gerir departamentos",
  "org.cost_centers.read": "Ver centros de custo",
  "org.cost_centers.manage": "Gerir centros de custo",
  "org.settings.manage": "Gerir configurações da empresa",

  // IAM (Módulo 01)
  "iam.members.read": "Ver utilizadores da empresa",
  "iam.members.invite": "Convidar utilizadores",
  "iam.members.update": "Alterar perfil de utilizadores",
  "iam.members.suspend": "Suspender/reactivar utilizadores da empresa",
  "iam.roles.read": "Ver perfis e permissões",
  "iam.api_clients.manage": "Gerir credenciais de API e contas de serviço da empresa",
  "integrations.events.read": "Ler o feed de eventos da empresa (API v1)",

  // Transversal
  "audit.read": "Ver audit log da empresa",
  "exchange_rates.read": "Ver taxas de câmbio",

  // Fase 2+ (reservadas; ainda sem UI)
  "mkt.quotations.read": "Ver cotações",
  "mkt.quotations.manage": "Criar/gerir cotações",
  "mkt.auctions.read": "Ver leilões publicados pela empresa",
  "mkt.auctions.manage": "Publicar, cancelar e adjudicar leilões",
  "mkt.bids.read": "Ver o marketplace e as propostas da empresa",
  "mkt.bids.manage": "Submeter e retirar propostas",
  "mkt.provider.manage": "Gerir o perfil de prestador da empresa",
  "odf.requests.read": "Ver pedidos de frete imediato da empresa",
  "odf.requests.manage": "Pedir, cancelar e avaliar frete imediato",
  "odf.fleet.manage": "Gerir viaturas e motoristas da frota",
  "odf.jobs.read": "Ver corridas de frete imediato feitas pela frota",
  "odf.driver": "Ficar online, receber e executar corridas (app do motorista)",
  "mkt.partners.read": "Ver parceiros",
  "mkt.partners.manage": "Gerir parceiros",
  "tms.shipments.read": "Ver expedições",
  "tms.shipments.manage": "Criar/gerir expedições",
  "tms.operations.read": "Ver operações logísticas",
  "tms.operations.manage": "Criar/partilhar operações logísticas",
  "tms.proofs.create": "Registar provas de recolha/entrega",
  "tel.devices.read": "Ver dispositivos, posições e geofences",
  "tel.devices.manage": "Registar, associar e revogar dispositivos de telemetria",
  "tel.geofences.manage": "Gerir geofences e regras de alerta",
  "tel.alerts.read": "Ver alertas de telemetria",
  "tel.alerts.manage": "Reconhecer e resolver alertas de telemetria",
  "trk.events.read": "Ver eventos de tracking",
  "trk.events.create": "Registar eventos de tracking",
  "dms.documents.read": "Ver documentos",
  "dms.documents.manage": "Carregar/gerir documentos",
  "dms.documents.approve": "Aprovar documentos",
  "sup.procurement.read": "Ver procurement",
  "sup.procurement.manage": "Gerir procurement",
  "fin.invoices.read": "Ver financeiro",
  "fin.invoices.manage": "Gerir financeiro",
  "fin.ledger.read": "Ver lançamentos financeiros (cobranças, comissões, estornos)",
  "fin.exchange_rates.manage": "Gerir taxas de câmbio próprias da empresa",
  "incidents.read": "Ver incidentes",
  "incidents.manage": "Gerir incidentes",
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const permissionModule = (p: Permission) => p.split(".")[0];

export const ROLE_KEYS = [
  "SUPER_ADMIN",
  "PLATFORM_OPERATIONS",
  "COMPANY_ADMIN",
  "LOGISTICS_MANAGER",
  "PROCUREMENT_OFFICER",
  "DOCUMENT_CONTROLLER",
  "FINANCE_OFFICER",
  "TRANSPORTER_ADMIN",
  "DRIVER",
  "CUSTOMER",
  "AUDITOR",
  "SERVICE_ACCOUNT",
] as const;

export type RoleKey = (typeof ROLE_KEYS)[number];
export type RoleScopeKey = "PLATFORM" | "ORGANIZATION";

export type RoleDefinition = {
  key: RoleKey;
  name: string;
  scope: RoleScopeKey;
  description: string;
  permissions: readonly Permission[];
};

/** Permissões que uma credencial de API pode receber (âmbitos). */
export const API_SCOPES = [
  "tms.shipments.read",
  "trk.events.read",
  "trk.events.create",
  "integrations.events.read",
] as const satisfies readonly Permission[];

const readOnly = ALL_PERMISSIONS.filter(
  (p) => !p.startsWith("platform.") && (p.endsWith(".read") || p === "audit.read"),
);
const businessAll = ALL_PERMISSIONS.filter((p) => !p.startsWith("platform."));

export const ROLE_DEFINITIONS: Record<RoleKey, RoleDefinition> = {
  SUPER_ADMIN: {
    key: "SUPER_ADMIN",
    name: "Super Administrator",
    scope: "PLATFORM",
    description: "Controlo total da plataforma.",
    permissions: ALL_PERMISSIONS,
  },
  PLATFORM_OPERATIONS: {
    key: "PLATFORM_OPERATIONS",
    name: "Platform Operations",
    scope: "PLATFORM",
    description: "Operação diária: aprovação de empresas, suporte e monitorização.",
    permissions: [
      "platform.access",
      "platform.organizations.read",
      "platform.organizations.approve",
      "platform.organizations.suspend",
      "platform.users.read",
      "platform.audit.read",
      "platform.providers.verify",
      "platform.freight_tariffs.manage",
      "platform.finance.manage",
      "exchange_rates.read",
    ],
  },
  COMPANY_ADMIN: {
    key: "COMPANY_ADMIN",
    name: "Company Administrator",
    scope: "ORGANIZATION",
    description: "Administra a empresa: dados, utilizadores, perfis e configurações.",
    permissions: businessAll,
  },
  LOGISTICS_MANAGER: {
    key: "LOGISTICS_MANAGER",
    name: "Logistics Manager",
    scope: "ORGANIZATION",
    description: "Planeia e acompanha expedições, transportes e incidentes.",
    permissions: [
      "org.profile.read",
      "org.cost_centers.read",
      "iam.members.read",
      "exchange_rates.read",
      "mkt.quotations.read",
      "mkt.quotations.manage",
      "mkt.auctions.read",
      "mkt.auctions.manage",
      "odf.requests.read",
      "odf.requests.manage",
      "mkt.partners.read",
      "tms.shipments.read",
      "tms.shipments.manage",
      "tms.operations.read",
      "tms.operations.manage",
      "tms.proofs.create",
      "tel.devices.read",
      "tel.devices.manage",
      "tel.geofences.manage",
      "tel.alerts.read",
      "tel.alerts.manage",
      "trk.events.read",
      "trk.events.create",
      "dms.documents.read",
      "dms.documents.manage",
      "incidents.read",
      "incidents.manage",
    ],
  },
  PROCUREMENT_OFFICER: {
    key: "PROCUREMENT_OFFICER",
    name: "Procurement Officer",
    scope: "ORGANIZATION",
    description: "Pedidos de cotação, fornecedores e compras de serviços logísticos.",
    permissions: [
      "org.profile.read",
      "org.cost_centers.read",
      "exchange_rates.read",
      "tms.shipments.read",
      "mkt.quotations.read",
      "mkt.quotations.manage",
      "mkt.partners.read",
      "mkt.partners.manage",
      "mkt.auctions.read",
      "mkt.auctions.manage",
      "odf.requests.read",
      "odf.requests.manage",
      "sup.procurement.read",
      "sup.procurement.manage",
      "dms.documents.read",
    ],
  },
  DOCUMENT_CONTROLLER: {
    key: "DOCUMENT_CONTROLLER",
    name: "Document Controller",
    scope: "ORGANIZATION",
    description: "Gestão documental: carregamento, versões e aprovação.",
    permissions: [
      "org.profile.read",
      "tms.shipments.read",
      "dms.documents.read",
      "dms.documents.manage",
      "dms.documents.approve",
    ],
  },
  FINANCE_OFFICER: {
    key: "FINANCE_OFFICER",
    name: "Finance Officer",
    scope: "ORGANIZATION",
    description: "Facturação, pagamentos, centros de custo e câmbios.",
    permissions: [
      "org.profile.read",
      "org.cost_centers.read",
      "org.cost_centers.manage",
      "exchange_rates.read",
      "fin.invoices.read",
      "fin.invoices.manage",
      "fin.ledger.read",
      "fin.exchange_rates.manage",
      "mkt.quotations.read",
      "tms.shipments.read",
      "dms.documents.read",
    ],
  },
  TRANSPORTER_ADMIN: {
    key: "TRANSPORTER_ADMIN",
    name: "Transporter Administrator",
    scope: "ORGANIZATION",
    description: "Gere a frota, motoristas e serviços de uma transportadora.",
    permissions: [
      "org.profile.read",
      "iam.members.read",
      "iam.members.invite",
      "exchange_rates.read",
      "mkt.quotations.read",
      "mkt.quotations.manage",
      "mkt.bids.read",
      "mkt.bids.manage",
      "mkt.provider.manage",
      "odf.fleet.manage",
      "odf.jobs.read",
      "fin.ledger.read",
      "tms.shipments.read",
      "tms.operations.read",
      "tms.operations.manage",
      "tms.proofs.create",
      "tel.devices.read",
      "tel.devices.manage",
      "tel.geofences.manage",
      "tel.alerts.read",
      "tel.alerts.manage",
      "trk.events.read",
      "trk.events.create",
      "dms.documents.read",
      "dms.documents.manage",
      "incidents.read",
      "incidents.manage",
    ],
  },
  DRIVER: {
    key: "DRIVER",
    name: "Driver",
    scope: "ORGANIZATION",
    description: "Executa transportes e regista eventos de tracking.",
    permissions: [
      "tms.shipments.read",
      "tms.proofs.create",
      "trk.events.read",
      "trk.events.create",
      "incidents.read",
      "incidents.manage",
      "odf.driver",
    ],
  },
  CUSTOMER: {
    key: "CUSTOMER",
    name: "Customer",
    scope: "ORGANIZATION",
    description: "Cliente final: acompanha expedições, cotações e documentos.",
    permissions: [
      "org.profile.read",
      "mkt.quotations.read",
      "odf.requests.read",
      "odf.requests.manage",
      "tms.shipments.read",
      "tms.operations.read",
      "trk.events.read",
      "dms.documents.read",
    ],
  },
  AUDITOR: {
    key: "AUDITOR",
    name: "Auditor",
    scope: "ORGANIZATION",
    description: "Acesso só de leitura, incluindo audit log.",
    permissions: readOnly,
  },
  SERVICE_ACCOUNT: {
    key: "SERVICE_ACCOUNT",
    name: "Service Account",
    scope: "ORGANIZATION",
    description: "Conta técnica de uma credencial de API. Não atribuível a pessoas.",
    permissions: API_SCOPES,
  },
};

/** Perfis atribuíveis a pessoas numa empresa (a conta de serviço só é criada com uma credencial de API). */
export const ORGANIZATION_ROLE_KEYS = ROLE_KEYS.filter(
  (k) => ROLE_DEFINITIONS[k].scope === "ORGANIZATION" && k !== "SERVICE_ACCOUNT",
);
export const PLATFORM_ROLE_KEYS = ROLE_KEYS.filter((k) => ROLE_DEFINITIONS[k].scope === "PLATFORM");

export function isRoleKey(value: string): value is RoleKey {
  return (ROLE_KEYS as readonly string[]).includes(value);
}
