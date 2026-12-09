/**
 * Frontend module registry mirrored from apps/api/src/shared/router.py
 * and each module's routers. Every entry maps to a real API prefix.
 */

export type ModuleResource = {
  key: string;
  title: string;
  description: string;
  /** Absolute path under /api/v1 (e.g. /customers or /finance/journals) */
  apiPath: string;
  listable?: boolean;
};

export type ErpModule = {
  key: string;
  title: string;
  description: string;
  href: string;
  group: "platform" | "foundation" | "organization" | "master-data" | "operations";
  icon:
  | "dashboard"
  | "shield"
  | "mail"
  | "voice"
  | "building"
  | "boxes"
  | "wallet"
  | "cart"
  | "truck"
  | "package"
  | "factory"
  | "quality"
  | "crm"
  | "hr"
  | "payroll"
  | "recruit"
  | "project"
  | "asset"
  | "service"
  | "helpdesk"
  | "incident"
  | "document"
  | "marketing"
  | "analytics"
  | "ecommerce";
  resources: ModuleResource[];
};

export const erpModules: ErpModule[] = [
  {
    key: "foundation",
    title: "Foundation",
    description:
      "Who can do what + how approvals, notifications, and audit work (auth, tenants, users, RBAC, engines, settings).",
    href: "/foundation",
    group: "foundation",
    icon: "shield",
    resources: [
      { key: "tenants", title: "Tenants", description: "Tenant registry", apiPath: "/tenants" },
      { key: "users", title: "Users", description: "User accounts and sessions", apiPath: "/users" },
      { key: "roles", title: "Roles", description: "RBAC roles", apiPath: "/roles" },
      {
        key: "permissions",
        title: "Permissions",
        description: "Permission catalog",
        apiPath: "/permissions",
      },
      {
        key: "workflows",
        title: "Workflows",
        description: "Workflow definitions and instances",
        apiPath: "/workflows/definitions",
      },
      {
        key: "workflow-instances",
        title: "Workflow Instances",
        description: "Running workflow instances",
        apiPath: "/workflows/instances",
      },
      {
        key: "notifications",
        title: "Notifications",
        description: "Templates and notification events",
        apiPath: "/notifications/templates",
      },
      { key: "audit", title: "Audit", description: "Audit logs and events", apiPath: "/audit/logs" },
      { key: "settings", title: "Settings", description: "System settings", apiPath: "/settings" },
    ],
  },
  {
    key: "email",
    title: "Email",
    description: "Compose, send, and track SMTP email delivery.",
    href: "/email",
    group: "foundation",
    icon: "mail",
    resources: [
      {
        key: "overview",
        title: "Overview",
        description: "Provider status and delivery KPIs",
        apiPath: "/notifications/email/overview",
        listable: false,
      },
      {
        key: "compose",
        title: "Compose",
        description: "Send an email via SMTP",
        apiPath: "/notifications/email/send",
        listable: false,
      },
      {
        key: "deliveries",
        title: "Deliveries",
        description: "Email delivery attempts and status",
        apiPath: "/notifications/deliveries",
      },
      {
        key: "events",
        title: "Events",
        description: "Outbound email event log",
        apiPath: "/notifications/events",
      },
    ],
  },
  {
    key: "voice-agent",
    title: "Voice assistant",
    description: "ElevenLabs conversational AI - voice and chat with ERP client tools.",
    href: "/voice-agent",
    group: "foundation",
    icon: "voice",
    resources: [
      {
        key: "signed-url",
        title: "Signed URL",
        description: "Private agent WebSocket authorization",
        apiPath: "/voice-agent/signed-url",
        listable: false,
      },
      {
        key: "agent-leads",
        title: "Agent leads API",
        description: "Stub lead lookup for server tools",
        apiPath: "/leads",
        listable: false,
      },
      {
        key: "agent-orders",
        title: "Agent orders API",
        description: "Stub order lookup for server tools",
        apiPath: "/orders",
        listable: false,
      },
    ],
  },
  {
    key: "organization",
    title: "Organization",
    description:
      "Where the company structure is — companies, branches, departments, and the org tree.",
    href: "/organization",
    group: "organization",
    icon: "building",
    resources: [
      { key: "companies", title: "Companies", description: "Legal entities", apiPath: "/companies" },
      { key: "branches", title: "Branches", description: "Operating branches", apiPath: "/branches" },
      {
        key: "departments",
        title: "Departments",
        description: "Departments",
        apiPath: "/departments",
      },
      {
        key: "business-units",
        title: "Business Units",
        description: "Business units",
        apiPath: "/business-units",
      },
      { key: "locations", title: "Locations", description: "Physical locations", apiPath: "/locations" },
      {
        key: "cost-centers",
        title: "Cost Centers",
        description: "Cost centers",
        apiPath: "/cost-centers",
      },
      {
        key: "profit-centers",
        title: "Profit Centers",
        description: "Profit centers",
        apiPath: "/profit-centers",
      },
      {
        key: "tree",
        title: "Org Tree",
        description: "Organization hierarchy",
        apiPath: "/organization/tree",
        listable: true,
      },
    ],
  },
  {
    key: "master-data",
    title: "Master Data",
    description:
      "Shared business masters used across every module (employees, customers, vendors, products, tax, warehouses).",
    href: "/master-data",
    group: "master-data",
    icon: "boxes",
    resources: [
      { key: "employees", title: "Employees", description: "Employee master", apiPath: "/employees" },
      {
        key: "customer-registrations",
        title: "Customer Registrations",
        description: "Customer Registration Forms with KYC and credit assessment",
        apiPath: "/party-registrations",
      },
      {
        key: "vendor-registrations",
        title: "Vendor Registrations",
        description: "Vendor Registration Forms with KYC and payment terms",
        apiPath: "/party-registrations",
      },
      { key: "customers", title: "Customers", description: "Customer master", apiPath: "/customers" },
      { key: "vendors", title: "Vendors", description: "Vendor master", apiPath: "/vendors" },
      { key: "products", title: "Products", description: "Product catalog", apiPath: "/products" },
      {
        key: "product-categories",
        title: "Product Categories",
        description: "Category tree",
        apiPath: "/product-categories",
      },
      { key: "uoms", title: "Units of Measure", description: "UOM catalog", apiPath: "/uoms" },
      { key: "currencies", title: "Currencies", description: "Currency codes", apiPath: "/currencies" },
      { key: "taxes", title: "Taxes", description: "Tax configuration", apiPath: "/taxes" },
      {
        key: "md-assets",
        title: "Asset Master",
        description: "Master-data assets",
        apiPath: "/assets",
      },
      { key: "warehouses", title: "Warehouses", description: "Warehouse master", apiPath: "/warehouses" },
    ],
  },
  {
    key: "finance",
    title: "Finance",
    description: "Double-entry GL, fiscal calendar, journals, AR/AP, tax, and reports.",
    href: "/finance",
    group: "operations",
    icon: "wallet",
    resources: [
      {
        key: "account-groups",
        title: "Account Groups",
        description: "COA group hierarchy",
        apiPath: "/finance/account-groups",
      },
      {
        key: "chart-of-accounts",
        title: "Chart of Accounts",
        description: "Assets, liabilities, equity, revenue, expenses",
        apiPath: "/finance/chart-of-accounts",
      },
      {
        key: "fiscal-years",
        title: "Fiscal Years",
        description: "Open, closed, and archived years",
        apiPath: "/finance/fiscal-years",
      },
      {
        key: "periods",
        title: "Periods",
        description: "Monthly periods and closing flags",
        apiPath: "/finance/periods",
      },
      {
        key: "journals",
        title: "Journals",
        description: "Manual, system, adjustment, and reversal entries",
        apiPath: "/finance/journals",
      },
      {
        key: "gl",
        title: "General Ledger",
        description: "Posted ledger inquiry",
        apiPath: "/finance/gl",
      },
      {
        key: "ar",
        title: "Accounts Receivable",
        description: "Customer dues and aging",
        apiPath: "/finance/ar",
      },
      {
        key: "ap",
        title: "Accounts Payable",
        description: "Vendor liabilities and aging",
        apiPath: "/finance/ap",
      },
      {
        key: "tax-register",
        title: "Tax Register",
        description: "GST/VAT/TDS register lines",
        apiPath: "/finance/tax-register",
      },
      {
        key: "currency-rates",
        title: "Currency Rates",
        description: "FX rates for multi-currency posting",
        apiPath: "/finance/currency-rates",
      },
      {
        key: "asset-transactions",
        title: "Asset Transactions",
        description: "Depreciation and asset accounting postings",
        apiPath: "/finance/asset-transactions",
      },
      {
        key: "reports",
        title: "Reports",
        description: "Trial balance and AR/AP aging",
        apiPath: "/finance/reports/trial-balance",
        listable: true,
      },
    ],
  },
  {
    key: "procurement",
    title: "Procurement",
    description: "SCM: OVF queue → vendor PO → GRN, plus full procure-to-pay.",
    href: "/procurement",
    group: "operations",
    icon: "truck",
    resources: [
      {
        key: "scm",
        title: "SCM Queue",
        description: "Finance-approved OVFs awaiting vendor PO",
        apiPath: "/procurement/scm/queue",
        listable: true,
      },
      {
        key: "requisitions",
        title: "Requisitions",
        description: "Internal purchase requests",
        apiPath: "/procurement/requisitions",
      },
      {
        key: "rfqs",
        title: "RFQs",
        description: "Requests for quotation",
        apiPath: "/procurement/rfqs",
      },
      {
        key: "vendor-quotations",
        title: "Vendor Quotations",
        description: "Supplier quote responses",
        apiPath: "/procurement/vendor-quotations",
      },
      {
        key: "comparisons",
        title: "Comparisons",
        description: "Vendor quote comparisons",
        apiPath: "/procurement/comparisons",
      },
      {
        key: "orders",
        title: "Purchase Orders",
        description: "All vendor POs - draft, issued, and GRN status",
        apiPath: "/procurement/orders",
      },
      {
        key: "grns",
        title: "GRNs",
        description: "Goods receipt notes",
        apiPath: "/procurement/grns",
      },
      {
        key: "delivery-challan",
        title: "Delivery Challan",
        description: "Customer delivery challans after GRN",
        apiPath: "/procurement/delivery-challan",
      },
      {
        key: "delivery-status",
        title: "Delivery Status",
        description: "Shipment and delivery tracking",
        apiPath: "/procurement/delivery-status",
      },
      {
        key: "tracker",
        title: "Tracker Upload",
        description: "Excel trackers merged into an extracted table",
        apiPath: "/procurement/scm/sheet-trackers",
      },
      {
        key: "correspondence",
        title: "Mails",
        description: "Order and delivery reminder mails across POs",
        apiPath: "/procurement/scm/correspondence",
      },
      {
        key: "invoices",
        title: "Vendor Invoices",
        description: "AP invoices and balances",
        apiPath: "/procurement/invoices",
      },
      {
        key: "vendors",
        title: "Vendors",
        description: "Vendor master list and add vendor",
        apiPath: "/vendors",
        listable: true,
      },
      {
        key: "returns",
        title: "Returns",
        description: "Purchase returns to vendors",
        apiPath: "/procurement/returns",
      },
      {
        key: "contracts",
        title: "Contracts",
        description: "Vendor contract agreements",
        apiPath: "/procurement/contracts",
      },
      {
        key: "performance",
        title: "Vendor Performance",
        description: "Supplier scorecards",
        apiPath: "/procurement/performance",
      },
    ],
  },
  {
    key: "inventory",
    title: "Inventory",
    description: "Warehouse stock, bins, batches, transfers, adjustments, and valuation.",
    href: "/inventory",
    group: "operations",
    icon: "package",
    resources: [
      {
        key: "stock",
        title: "Stock",
        description: "On-hand, reserved, and available balances",
        apiPath: "/inventory/stock",
      },
      {
        key: "bins",
        title: "Bins",
        description: "Storage bin locations",
        apiPath: "/inventory/bins",
      },
      {
        key: "batches",
        title: "Batches",
        description: "Batch and lot tracking",
        apiPath: "/inventory/batches",
      },
      {
        key: "serials",
        title: "Serials",
        description: "Serial number tracking",
        apiPath: "/inventory/serials",
      },
      {
        key: "reservations",
        title: "Reservations",
        description: "Stock reserved for demand",
        apiPath: "/inventory/reservations",
      },
      {
        key: "transfers",
        title: "Transfers",
        description: "Inter-warehouse stock moves",
        apiPath: "/inventory/transfers",
      },
      {
        key: "adjustments",
        title: "Adjustments",
        description: "Quantity corrections",
        apiPath: "/inventory/adjustments",
      },
      {
        key: "cycle-counts",
        title: "Cycle Counts",
        description: "Physical count programs",
        apiPath: "/inventory/cycle-counts",
      },
      {
        key: "policies",
        title: "Policies",
        description: "Reorder points and safety stock",
        apiPath: "/inventory/policies",
      },
      {
        key: "valuation",
        title: "Valuation",
        description: "Cost layers and valuation",
        apiPath: "/inventory/valuation/layers",
      },
      {
        key: "reports",
        title: "Reports",
        description: "Stock summary and batch expiry",
        apiPath: "/inventory/reports/stock-summary",
        listable: true,
      },
    ],
  },
  {
    key: "manufacturing",
    title: "Manufacturing",
    description:
      "Production lifecycle - BOMs, routings, work orders, material issues, FG receipts, WIP, scrap, and variances.",
    href: "/manufacturing",
    group: "operations",
    icon: "factory",
    resources: [
      {
        key: "boms",
        title: "BOMs",
        description: "Product structures and revisions",
        apiPath: "/manufacturing/boms",
      },
      {
        key: "routings",
        title: "Routings",
        description: "Operation sequences and work centers",
        apiPath: "/manufacturing/routings",
      },
      {
        key: "work-centers",
        title: "Work Centers",
        description: "Capacity and shop-floor centers",
        apiPath: "/manufacturing/work-centers",
      },
      {
        key: "machines",
        title: "Machines",
        description: "Machine status and utilization",
        apiPath: "/manufacturing/machines",
      },
      {
        key: "production-orders",
        title: "Production Orders",
        description: "Work orders and planned quantities",
        apiPath: "/manufacturing/production-orders",
      },
      {
        key: "material-issues",
        title: "Material Issues",
        description: "Issue components to the floor",
        apiPath: "/manufacturing/material-issues",
      },
      {
        key: "material-returns",
        title: "Material Returns",
        description: "Return unused components",
        apiPath: "/manufacturing/material-returns",
      },
      {
        key: "production-receipts",
        title: "Production Receipts",
        description: "Finished goods into inventory",
        apiPath: "/manufacturing/production-receipts",
      },
      {
        key: "scrap",
        title: "Scrap",
        description: "Process and material scrap",
        apiPath: "/manufacturing/scrap",
      },
      {
        key: "wip",
        title: "WIP",
        description: "Work-in-progress cost balances",
        apiPath: "/manufacturing/wip",
      },
      {
        key: "variances",
        title: "Variances",
        description: "Standard vs actual production variances",
        apiPath: "/manufacturing/variances",
      },
    ],
  },
  {
    key: "quality",
    title: "Quality",
    description:
      "Quality lifecycle - inspection plans, IQC/IPQC/FQC, defects, NCRs, CAPA, supplier scores, complaints, and audits.",
    href: "/quality",
    group: "operations",
    icon: "quality",
    resources: [
      {
        key: "plans",
        title: "Inspection Plans",
        description: "Inspection plan masters",
        apiPath: "/quality/plans",
      },
      {
        key: "sampling-plans",
        title: "Sampling Plans",
        description: "AQL and sampling rules",
        apiPath: "/quality/sampling-plans",
      },
      {
        key: "characteristics",
        title: "Characteristics",
        description: "Measurable quality traits",
        apiPath: "/quality/characteristics",
      },
      {
        key: "defect-types",
        title: "Defect Types",
        description: "Defect catalog and severity",
        apiPath: "/quality/defect-types",
      },
      {
        key: "incoming-inspections",
        title: "Incoming Inspections",
        description: "Incoming quality control",
        apiPath: "/quality/incoming-inspections",
      },
      {
        key: "inprocess-inspections",
        title: "In-Process Inspections",
        description: "In-process quality control",
        apiPath: "/quality/inprocess-inspections",
      },
      {
        key: "final-inspections",
        title: "Final Inspections",
        description: "Final quality control",
        apiPath: "/quality/final-inspections",
      },
      {
        key: "defects",
        title: "Defects",
        description: "Logged defect records",
        apiPath: "/quality/defects",
      },
      {
        key: "ncrs",
        title: "NCRs",
        description: "Non-conformance reports",
        apiPath: "/quality/ncrs",
      },
      {
        key: "capas",
        title: "CAPAs",
        description: "Corrective and preventive actions",
        apiPath: "/quality/capas",
      },
      {
        key: "supplier-quality",
        title: "Supplier Quality",
        description: "Supplier quality scores",
        apiPath: "/quality/supplier-quality",
      },
      {
        key: "complaints",
        title: "Complaints",
        description: "Customer quality complaints",
        apiPath: "/quality/complaints",
      },
      {
        key: "audits",
        title: "Audits",
        description: "Internal and supplier audits",
        apiPath: "/quality/audits",
      },
      {
        key: "scores",
        title: "Scores",
        description: "Published quality scores",
        apiPath: "/quality/scores",
      },
    ],
  },
  {
    key: "crm",
    title: "CRM",
    description:
      "Lead-to-deal workspace - leads, opportunities, campaigns, tasks, meetings, and customer feedback.",
    href: "/crm",
    group: "operations",
    icon: "crm",
    resources: [
      {
        key: "my-jobs",
        title: "My Jobs",
        description: "Team approval inbox - approve or reject with remarks",
        apiPath: "/crm/my-jobs",
      },
      {
        key: "companies",
        title: "Company",
        description: "Sales accounts - the only entry point for creating leads",
        apiPath: "/crm/companies",
      },
      {
        key: "opportunities",
        title: "Opportunities",
        description: "Deals converted from leads - BOQ to Won/Lost blueprint",
        apiPath: "/crm/opportunities",
      },
      {
        key: "quotes",
        title: "Quotes",
        description: "Customer quotations with margin-gated approvals",
        apiPath: "/crm/quotes",
      },
      {
        key: "ovf",
        title: "OVF",
        description: "Order Value Forms - approval, SCM share, and deal-won",
        apiPath: "/crm/ovf",
      },
      {
        key: "inventory-aging",
        title: "Stock & Aging",
        description: "Shared stock aging and ownership view (synced with Procurement)",
        apiPath: "/crm/inventory-aging",
      },
      {
        key: "contacts",
        title: "Contacts",
        description: "Company contact persons",
        apiPath: "/crm/contacts",
      },
      {
        key: "products",
        title: "Products",
        description: "Product / SKU catalog for quote and OVF lines",
        apiPath: "/crm/products",
      },
      {
        key: "lead-sources",
        title: "Lead Sources",
        description: "Lead origin catalog",
        apiPath: "/crm/lead-sources",
      },
      {
        key: "leads",
        title: "Leads",
        description: "Sales leads and prospects",
        apiPath: "/crm/leads",
      },
      {
        key: "lead-assignments",
        title: "Lead Assignments",
        description: "Lead ownership history",
        apiPath: "/crm/lead-assignments",
      },
      {
        key: "lead-activities",
        title: "Lead Activities",
        description: "Calls, notes, and lead tasks",
        apiPath: "/crm/lead-activities",
      },
      {
        key: "pipelines",
        title: "Pipelines",
        description: "Sales pipeline definitions",
        apiPath: "/crm/pipelines",
      },
      {
        key: "opportunities",
        title: "Opportunities",
        description: "Deals and expected revenue",
        apiPath: "/crm/opportunities",
      },
      {
        key: "opportunity-stages",
        title: "Opportunity Stages",
        description: "Pipeline stage history",
        apiPath: "/crm/opportunity-stages",
      },
      {
        key: "campaigns",
        title: "Campaigns",
        description: "Marketing campaigns",
        apiPath: "/crm/campaigns",
      },
      {
        key: "interactions",
        title: "Interactions",
        description: "Customer interactions",
        apiPath: "/crm/interactions",
      },
      {
        key: "tasks",
        title: "Tasks",
        description: "CRM sales tasks",
        apiPath: "/crm/tasks",
      },
      {
        key: "followups",
        title: "Follow-ups",
        description: "Scheduled follow-ups",
        apiPath: "/crm/followups",
      },
      {
        key: "meetings",
        title: "Meetings",
        description: "Meeting schedule",
        apiPath: "/crm/meetings",
      },
      {
        key: "call-logs",
        title: "Call Logs",
        description: "Call activity log",
        apiPath: "/crm/call-logs",
      },
      {
        key: "email-logs",
        title: "Email Logs",
        description: "Email activity log",
        apiPath: "/crm/email-logs",
      },
      {
        key: "visit-logs",
        title: "Visit Logs",
        description: "Field visit log",
        apiPath: "/crm/visit-logs",
      },
      {
        key: "customer-feedback",
        title: "Customer Feedback",
        description: "Customer feedback records",
        apiPath: "/crm/customer-feedback",
      },
      {
        key: "customer-satisfaction",
        title: "Customer Satisfaction",
        description: "CSAT score records",
        apiPath: "/crm/customer-satisfaction",
      },
    ],
  },
  {
    key: "hr",
    title: "HRMS",
    description:
      "Retired in this ERP — HRMS is a separate app. Import employees via Organization → Users → API settings.",
    href: "/organization/users/hrms-api",
    group: "operations",
    icon: "hr",
    resources: [
      {
        key: "designations",
        title: "Designations",
        description: "Job designation masters",
        apiPath: "/hr/designations",
      },
      {
        key: "employee-profiles",
        title: "Employee Profiles",
        description: "Employee master profiles",
        apiPath: "/hr/employee-profiles",
      },
      {
        key: "employment",
        title: "Employment",
        description: "Employment contracts and status",
        apiPath: "/hr/employment",
      },
      {
        key: "shifts",
        title: "Shifts",
        description: "Shift definitions",
        apiPath: "/hr/shifts",
      },
      {
        key: "shift-assignments",
        title: "Shift Assignments",
        description: "Employee shift roster",
        apiPath: "/hr/shift-assignments",
      },
      {
        key: "holiday-calendars",
        title: "Holiday Calendars",
        description: "Company holiday calendars",
        apiPath: "/hr/holiday-calendars",
      },
      {
        key: "leave-types",
        title: "Leave Types",
        description: "Leave type catalog",
        apiPath: "/hr/leave-types",
      },
      {
        key: "leave-balances",
        title: "Leave Balances",
        description: "Employee leave balances",
        apiPath: "/hr/leave-balances",
      },
      {
        key: "leave-requests",
        title: "Leave Requests",
        description: "Leave applications and approvals",
        apiPath: "/hr/leave-requests",
      },
      {
        key: "attendance",
        title: "Attendance",
        description: "Daily attendance records",
        apiPath: "/hr/attendance",
      },
      {
        key: "employee-documents",
        title: "Employee Documents",
        description: "HR document vault",
        apiPath: "/hr/employee-documents",
      },
      {
        key: "performance-reviews",
        title: "Performance Reviews",
        description: "Review cycles and ratings",
        apiPath: "/hr/performance-reviews",
      },
      {
        key: "goals",
        title: "Goals",
        description: "Employee goals and OKRs",
        apiPath: "/hr/goals",
      },
      {
        key: "appraisals",
        title: "Appraisals",
        description: "Appraisal scorecards",
        apiPath: "/hr/appraisals",
      },
      {
        key: "training",
        title: "Training",
        description: "Training programs",
        apiPath: "/hr/training",
      },
      {
        key: "separation",
        title: "Separation",
        description: "Resignation and exit process",
        apiPath: "/hr/separation",
      },
    ],
  },
  {
    key: "employee_app",
    title: "Employee App",
    description:
      "Administer the mobile ESS backend — app settings map, notifications, attendance, leave, feed, flags, and HRMS pull API keys.",
    href: "/employee-app",
    group: "operations",
    icon: "hr",
    resources: [
      {
        key: "dashboard",
        title: "Dashboard",
        description: "ESS mobile admin KPIs",
        apiPath: "/ess/admin/dashboard",
        listable: false,
      },
      {
        key: "app-settings",
        title: "App settings",
        description: "End-to-end mobile feature map and version policy",
        apiPath: "/ess/admin/app-settings",
        listable: false,
      },
      {
        key: "attendance",
        title: "Attendance & Leave",
        description: "Punches and leave approvals",
        apiPath: "/ess/admin/attendance",
      },
      {
        key: "feed",
        title: "Feed moderation",
        description: "Hide feed posts and stories",
        apiPath: "/ess/admin/feed/posts",
      },
      {
        key: "feature-flags",
        title: "Feature flags",
        description: "Mobile capability toggles",
        apiPath: "/ess/admin/feature-flags",
        listable: false,
      },
      {
        key: "face-settings",
        title: "Face settings",
        description: "Attendance face match, liveness, and replay controls",
        apiPath: "/ess/admin/face-settings",
        listable: false,
      },
      {
        key: "notifications",
        title: "Notifications",
        description: "Push diagnostics and test send",
        apiPath: "/ess/admin/notifications/test",
        listable: false,
      },
      {
        key: "device-tokens",
        title: "Device tokens",
        description: "Registered push tokens",
        apiPath: "/ess/admin/device-tokens",
      },
      {
        key: "integration",
        title: "Integration",
        description: "HRMS pull API key",
        apiPath: "/ess/admin/integration",
        listable: false,
      },
    ],
  },
  {
    key: "erp_users",
    title: "ERP Users",
    description:
      "Unique sign-in activity across ERP web and ESS mobile, with assigned modules and Excel export.",
    href: "/erp-users",
    group: "operations",
    icon: "shield",
    resources: [
      {
        key: "activity-report",
        title: "Usage report",
        description: "Who signed in, who did not, and which modules they hold",
        apiPath: "/users/activity-report",
        listable: false,
      },
    ],
  },
  {
    key: "payroll",
    title: "Payroll",
    description:
      "Compensation lifecycle - periods, salary structures, payroll runs, payslips, bonuses, loans, and statutory.",
    href: "/payroll",
    group: "operations",
    icon: "payroll",
    resources: [
      {
        key: "payroll-periods",
        title: "Payroll Periods",
        description: "Pay cycle periods",
        apiPath: "/payroll/payroll-periods",
      },
      {
        key: "salary-structures",
        title: "Salary Structures",
        description: "Compensation structure templates",
        apiPath: "/payroll/salary-structures",
      },
      {
        key: "salary-components",
        title: "Salary Components",
        description: "Earnings and deduction components",
        apiPath: "/payroll/salary-components",
      },
      {
        key: "employee-salaries",
        title: "Employee Salaries",
        description: "Employee salary assignments",
        apiPath: "/payroll/employee-salaries",
      },
      {
        key: "earning-types",
        title: "Earning Types",
        description: "Earning type catalog",
        apiPath: "/payroll/earning-types",
      },
      {
        key: "deduction-types",
        title: "Deduction Types",
        description: "Deduction type catalog",
        apiPath: "/payroll/deduction-types",
      },
      {
        key: "tax-configurations",
        title: "Tax Configurations",
        description: "Payroll tax rules",
        apiPath: "/payroll/tax-configurations",
      },
      {
        key: "statutory-contributions",
        title: "Statutory Contributions",
        description: "PF, ESI, and statutory",
        apiPath: "/payroll/statutory-contributions",
      },
      {
        key: "payroll-runs",
        title: "Payroll Runs",
        description: "Payroll calculation runs",
        apiPath: "/payroll/payroll-runs",
      },
      {
        key: "payslips",
        title: "Payslips",
        description: "Generated employee payslips",
        apiPath: "/payroll/payslips",
      },
      {
        key: "bonuses",
        title: "Bonuses",
        description: "Bonus and incentive payments",
        apiPath: "/payroll/bonuses",
      },
      {
        key: "reimbursements",
        title: "Reimbursements",
        description: "Expense reimbursements",
        apiPath: "/payroll/reimbursements",
      },
      {
        key: "loans",
        title: "Loans",
        description: "Employee loans and advances",
        apiPath: "/payroll/loans",
      },
      {
        key: "payroll-adjustments",
        title: "Adjustments",
        description: "Payroll adjustments",
        apiPath: "/payroll/payroll-adjustments",
      },
      {
        key: "payroll-summaries",
        title: "Summaries",
        description: "Period payroll summaries",
        apiPath: "/payroll/payroll-summaries",
      },
    ],
  },
  {
    key: "recruitment",
    title: "Recruitment",
    description:
      "Hire-to-onboard ATS - requisitions, postings, candidates, applications, interviews, offers, BGV, and onboarding.",
    href: "/recruitment",
    group: "operations",
    icon: "recruit",
    resources: [
      {
        key: "job-requisitions",
        title: "Job Requisitions",
        description: "Approved openings and hiring demand",
        apiPath: "/recruitment/job-requisitions",
      },
      {
        key: "job-postings",
        title: "Job Postings",
        description: "Published channels for requisitions",
        apiPath: "/recruitment/job-postings",
      },
      {
        key: "recruitment-sources",
        title: "Sources",
        description: "Attribution channels and agencies",
        apiPath: "/recruitment/recruitment-sources",
      },
      {
        key: "recruiters",
        title: "Recruiters",
        description: "Recruiter directory and capacity",
        apiPath: "/recruitment/recruiters",
      },
      {
        key: "candidates",
        title: "Candidates",
        description: "Pre-employee talent master",
        apiPath: "/recruitment/candidates",
      },
      {
        key: "applications",
        title: "Applications",
        description: "Candidate ↔ posting pipeline",
        apiPath: "/recruitment/applications",
      },
      {
        key: "application-stages",
        title: "Application Stages",
        description: "Stage history and SLA trail",
        apiPath: "/recruitment/application-stages",
      },
      {
        key: "interviews",
        title: "Interviews",
        description: "Schedules, panels, and results",
        apiPath: "/recruitment/interviews",
      },
      {
        key: "interview-feedback",
        title: "Interview Feedback",
        description: "Scores and recommendations",
        apiPath: "/recruitment/interview-feedback",
      },
      {
        key: "offers",
        title: "Offers",
        description: "Compensation offers and validity",
        apiPath: "/recruitment/offers",
      },
      {
        key: "background-verifications",
        title: "Background Checks",
        description: "BGV clearance workflow",
        apiPath: "/recruitment/background-verifications",
      },
      {
        key: "talent-pools",
        title: "Talent Pools",
        description: "Passive / future-hire pools",
        apiPath: "/recruitment/talent-pools",
      },
      {
        key: "onboarding",
        title: "Onboarding",
        description: "Pre-employee handoff to HR",
        apiPath: "/recruitment/onboarding",
      },
      {
        key: "onboarding-tasks",
        title: "Onboarding Tasks",
        description: "Task checklist per hire",
        apiPath: "/recruitment/onboarding-tasks",
      },
    ],
  },
  {
    key: "projects",
    title: "Projects",
    description:
      "PMO delivery - portfolio, WBS, tasks, timesheets, resources, budgets, costs, issues, risks, and change control.",
    href: "/projects",
    group: "operations",
    icon: "project",
    resources: [
      {
        key: "projects",
        title: "Projects",
        description: "Portfolio / project register",
        apiPath: "/projects/projects",
      },
      {
        key: "project-phases",
        title: "Phases",
        description: "WBS phase structure",
        apiPath: "/projects/project-phases",
      },
      {
        key: "project-milestones",
        title: "Milestones",
        description: "Delivery checkpoints",
        apiPath: "/projects/project-milestones",
      },
      {
        key: "project-tasks",
        title: "Tasks",
        description: "Work breakdown tasks",
        apiPath: "/projects/project-tasks",
      },
      {
        key: "timesheets",
        title: "Timesheets",
        description: "Time capture headers",
        apiPath: "/projects/timesheets",
      },
      {
        key: "timesheet-entries",
        title: "Timesheet Entries",
        description: "Daily hour lines",
        apiPath: "/projects/timesheet-entries",
      },
      {
        key: "resource-plans",
        title: "Resource Plans",
        description: "Capacity planning",
        apiPath: "/projects/resource-plans",
      },
      {
        key: "resource-allocations",
        title: "Resource Allocations",
        description: "Named allocations",
        apiPath: "/projects/resource-allocations",
      },
      {
        key: "project-budgets",
        title: "Budgets",
        description: "Budget lines by type",
        apiPath: "/projects/project-budgets",
      },
      {
        key: "project-costs",
        title: "Costs",
        description: "Actual cost postings",
        apiPath: "/projects/project-costs",
      },
      {
        key: "project-issues",
        title: "Issues",
        description: "Issue register",
        apiPath: "/projects/project-issues",
      },
      {
        key: "project-risks",
        title: "Risks",
        description: "Risk register",
        apiPath: "/projects/project-risks",
      },
      {
        key: "change-requests",
        title: "Change Requests",
        description: "Scope / change board",
        apiPath: "/projects/change-requests",
      },
      {
        key: "project-documents",
        title: "Documents",
        description: "Project document library",
        apiPath: "/projects/project-documents",
      },
    ],
  },
  {
    key: "assets-it",
    title: "IT Assets",
    description:
      "IT asset lifecycle — registration, assignment, maintenance, disposal, and reporting.",
    href: "/assets",
    group: "operations",
    icon: "asset",
    resources: [],
  },
  {
    key: "assets-non-it",
    title: "Non-IT Assets",
    description:
      "Non-IT asset inventory — furniture, facilities, and other non-IT equipment.",
    href: "/assets/non-it",
    group: "operations",
    icon: "package",
    resources: [],
  },
  {
    key: "assets",
    title: "Asset Management",
    description:
      "Physical asset lifecycle - registration, tracking, assignment, maintenance, QR, and reporting.",
    href: "/assets",
    group: "operations",
    icon: "asset",
    resources: [
      {
        key: "assets",
        title: "All Assets",
        description: "Operational asset register",
        apiPath: "/assets/assets",
      },
      {
        key: "incoming-assets",
        title: "Incoming Assets",
        description: "IT receiving for Procurement GRN lines",
        apiPath: "/assets/incoming-assets",
      },
      {
        key: "incoming-assets-qc",
        title: "Incoming QC",
        description: "QC accept/reject for arrived incoming assets",
        apiPath: "/assets/incoming-assets/qc",
      },
      {
        key: "asset-registration",
        title: "Pending Registration",
        description: "Register QC-accepted incoming units as assets",
        apiPath: "/assets/registration-queue",
      },
      {
        key: "assets-new",
        title: "Add Asset",
        description: "Register a new asset",
        apiPath: "/assets/assets",
        listable: false,
      },
      {
        key: "asset-categories",
        title: "Categories",
        description: "Asset category taxonomy (internal)",
        apiPath: "/assets/asset-categories",
        listable: false,
      },
      {
        key: "asset-types",
        title: "Asset Types",
        description: "IT asset type master (CRUD)",
        apiPath: "/assets/asset-types",
        listable: false,
      },
      {
        key: "locations",
        title: "Locations",
        description: "IT Location → Building master",
        apiPath: "/assets/site-locations",
        listable: false,
      },
      {
        key: "asset-assignments",
        title: "Asset Assignment",
        description: "Custodian assignments and returns",
        apiPath: "/assets/asset-assignments",
      },
      {
        key: "asset-dc-challans",
        title: "DC Challan",
        description: "Delivery challan tracking for employee issues",
        apiPath: "/assets/asset-dc-challans",
      },
      {
        key: "asset-transfers",
        title: "Transfers",
        description: "Asset transfer documents",
        apiPath: "/assets/asset-transfers",
      },
      {
        key: "asset-maintenances",
        title: "Maintenance",
        description: "Maintenance work orders",
        apiPath: "/assets/asset-maintenances",
      },
      {
        key: "asset-depreciations",
        title: "Depreciation",
        description: "Depreciation runs and postings",
        apiPath: "/assets/asset-depreciations",
      },
      {
        key: "asset-disposals",
        title: "Disposals",
        description: "Asset disposal documents",
        apiPath: "/assets/asset-disposals",
      },
      {
        key: "asset-revaluations",
        title: "Revaluation",
        description: "Asset revaluation documents",
        apiPath: "/assets/asset-revaluations",
      },
      {
        key: "asset-audits",
        title: "Audits",
        description: "Physical verification and audits",
        apiPath: "/assets/asset-audits",
      },
      {
        key: "asset-warranties",
        title: "Warranties",
        description: "Warranty coverage records",
        apiPath: "/assets/asset-warranties",
      },
      {
        key: "asset-insurances",
        title: "Insurance",
        description: "Insurance policies for assets",
        apiPath: "/assets/asset-insurances",
      },
      {
        key: "asset-components",
        title: "Components",
        description: "Asset component breakdown",
        apiPath: "/assets/asset-components",
      },
      {
        key: "asset-locations",
        title: "Asset Locations",
        description: "Asset-specific location assignments",
        apiPath: "/assets/asset-locations",
      },
      {
        key: "maintenance-plans",
        title: "Maintenance Plans",
        description: "Preventive maintenance schedules",
        apiPath: "/assets/maintenance-plans",
      },
      {
        key: "service-histories",
        title: "Service History",
        description: "Completed service events",
        apiPath: "/assets/service-histories",
      },
      {
        key: "asset-checklists",
        title: "Checklists",
        description: "Inspection and audit checklists",
        apiPath: "/assets/asset-checklists",
      },
      {
        key: "meter-readings",
        title: "Meter Readings",
        description: "Usage and meter capture",
        apiPath: "/assets/meter-readings",
      },
      {
        key: "asset-documents",
        title: "Documents",
        description: "Asset document attachments",
        apiPath: "/assets/asset-documents",
      },
      {
        key: "asset-notifications",
        title: "Notifications",
        description: "Asset notification rules",
        apiPath: "/assets/asset-notifications",
      },
      {
        key: "qr-barcode",
        title: "QR / Barcode",
        description: "Generate and scan asset labels",
        apiPath: "/assets/assets",
        listable: false,
      },
      {
        key: "reports",
        title: "Reports",
        description: "Inventory, assignment, and maintenance reports",
        apiPath: "/assets/reports",
      },
      {
        key: "settings",
        title: "Settings",
        description: "Asset module preferences",
        apiPath: "/assets/assets",
        listable: false,
      },
    ],
  },
  {
    key: "service",
    title: "Service",
    description:
      "Service request tickets - Service Head assigns engineers; engineers work assigned tickets, SLAs, and mailbox.",
    href: "/service",
    group: "operations",
    icon: "service",
    resources: [
      {
        key: "service-request-tickets",
        title: "Request Tickets",
        description: "SOP service request ticket workflow",
        apiPath: "/service/service-request-tickets",
      },
      {
        key: "service-categories",
        title: "Categories",
        description: "Service category catalog",
        apiPath: "/service/service-categories",
      },
      {
        key: "service-requests",
        title: "Requests",
        description: "Customer service requests",
        apiPath: "/service/service-requests",
      },
      {
        key: "service-tickets",
        title: "Tickets",
        description: "Operational ticket queue",
        apiPath: "/service/service-tickets",
      },
      {
        key: "service-assignments",
        title: "Assignments",
        description: "Technician dispatch",
        apiPath: "/service/service-assignments",
      },
      {
        key: "service-schedules",
        title: "Schedules",
        description: "Visit / WO schedules",
        apiPath: "/service/service-schedules",
      },
      {
        key: "work-orders",
        title: "Work Orders",
        description: "Field work orders",
        apiPath: "/service/work-orders",
      },
      {
        key: "service-tasks",
        title: "Tasks",
        description: "WO task checklist",
        apiPath: "/service/service-tasks",
      },
      {
        key: "service-visits",
        title: "Visits",
        description: "On-site field visits",
        apiPath: "/service/service-visits",
      },
      {
        key: "service-materials",
        title: "Materials",
        description: "Parts & materials used",
        apiPath: "/service/service-materials",
      },
      {
        key: "time-entries",
        title: "Time Entries",
        description: "Labor time capture",
        apiPath: "/service/time-entries",
      },
      {
        key: "service-slas",
        title: "SLAs",
        description: "SLA policy definitions",
        apiPath: "/service/service-slas",
      },
      {
        key: "service-escalations",
        title: "Escalations",
        description: "SLA breach escalations",
        apiPath: "/service/service-escalations",
      },
      {
        key: "service-contracts",
        title: "Contracts",
        description: "AMC / service contracts",
        apiPath: "/service/service-contracts",
      },
      {
        key: "service-feedback",
        title: "Feedback",
        description: "Customer CSAT feedback",
        apiPath: "/service/service-feedback",
      },
    ],
  },
  {
    key: "incident-tickets",
    title: "Incident Tickets",
    description:
      "Standalone Excel feedback tickets — separate from Service Management. Visible only when this module is assigned.",
    href: "/incident-tickets",
    group: "operations",
    icon: "incident",
    resources: [
      {
        key: "tickets",
        title: "Tickets",
        description: "Create and view incident tickets",
        apiPath: "/incident-tickets/tickets",
      },
    ],
  },
  {
    key: "helpdesk",
    title: "Helpdesk",
    description:
      "Customer support - tickets, assignments, SLA, escalations, knowledge base, resolutions, and feedback.",
    href: "/helpdesk",
    group: "operations",
    icon: "helpdesk",
    resources: [
      {
        key: "ticket-categories",
        title: "Categories",
        description: "Ticket category catalog",
        apiPath: "/helpdesk/ticket-categories",
      },
      {
        key: "ticket-priorities",
        title: "Priorities",
        description: "Priority definitions",
        apiPath: "/helpdesk/ticket-priorities",
      },
      {
        key: "tickets",
        title: "Tickets",
        description: "Support ticket queue",
        apiPath: "/helpdesk/tickets",
      },
      {
        key: "ticket-assignments",
        title: "Assignments",
        description: "Agent assignments",
        apiPath: "/helpdesk/ticket-assignments",
      },
      {
        key: "ticket-comments",
        title: "Comments",
        description: "Ticket collaboration",
        apiPath: "/helpdesk/ticket-comments",
      },
      {
        key: "ticket-slas",
        title: "SLAs",
        description: "Ticket SLA policies",
        apiPath: "/helpdesk/ticket-slas",
      },
      {
        key: "ticket-escalations",
        title: "Escalations",
        description: "SLA breach escalations",
        apiPath: "/helpdesk/ticket-escalations",
      },
      {
        key: "knowledge-bases",
        title: "Knowledge Bases",
        description: "KB spaces",
        apiPath: "/helpdesk/knowledge-bases",
      },
      {
        key: "knowledge-articles",
        title: "Articles",
        description: "Self-service articles",
        apiPath: "/helpdesk/knowledge-articles",
      },
      {
        key: "resolutions",
        title: "Resolutions",
        description: "Closure resolutions",
        apiPath: "/helpdesk/resolutions",
      },
      {
        key: "support-teams",
        title: "Support Teams",
        description: "Agent teams",
        apiPath: "/helpdesk/support-teams",
      },
      {
        key: "support-shifts",
        title: "Shifts",
        description: "Support shifts",
        apiPath: "/helpdesk/support-shifts",
      },
      {
        key: "support-schedules",
        title: "Schedules",
        description: "Coverage schedules",
        apiPath: "/helpdesk/support-schedules",
      },
      {
        key: "customer-feedback",
        title: "Feedback",
        description: "CSAT / customer feedback",
        apiPath: "/helpdesk/customer-feedback",
      },
    ],
  },
  {
    key: "documents",
    title: "Documents",
    description:
      "DMS - folders, library, versions, tags, permissions, shares, approvals, workflows, templates, retention, and archives.",
    href: "/documents",
    group: "operations",
    icon: "document",
    resources: [
      {
        key: "folders",
        title: "Folders",
        description: "Folder tree / catalog",
        apiPath: "/documents/folders",
      },
      {
        key: "documents",
        title: "Documents",
        description: "Central document library",
        apiPath: "/documents/documents",
      },
      {
        key: "pdf-editor",
        title: "PDF Editor",
        description: "Fill and sign PDFs in the browser",
        apiPath: "/documents/documents",
      },
      {
        key: "document-versions",
        title: "Versions",
        description: "Version control / check-in",
        apiPath: "/documents/document-versions",
      },
      {
        key: "document-tags",
        title: "Tags",
        description: "Classification tags",
        apiPath: "/documents/document-tags",
      },
      {
        key: "document-permissions",
        title: "Permissions",
        description: "Document ACL",
        apiPath: "/documents/document-permissions",
      },
      {
        key: "document-shares",
        title: "Shares",
        description: "Secure sharing links",
        apiPath: "/documents/document-shares",
      },
      {
        key: "document-approvals",
        title: "Approvals",
        description: "Publish approvals",
        apiPath: "/documents/document-approvals",
      },
      {
        key: "document-workflows",
        title: "Workflows",
        description: "Doc approval workflows",
        apiPath: "/documents/document-workflows",
      },
      {
        key: "templates",
        title: "Templates",
        description: "Authoring templates",
        apiPath: "/documents/templates",
      },
      {
        key: "retention-policies",
        title: "Retention Policies",
        description: "Retention & disposal rules",
        apiPath: "/documents/retention-policies",
      },
      {
        key: "archives",
        title: "Archives",
        description: "Archived records vault",
        apiPath: "/documents/archives",
      },
    ],
  },
  {
    key: "marketing",
    title: "Marketing & Social",
    description:
      "Marketing operations - campaigns, tasks, AI studio, campaign workspace, workload analytics, and publishing.",
    href: "/marketing",
    group: "operations",
    icon: "marketing",
    resources: [
      {
        key: "campaigns",
        title: "Campaigns",
        description: "Marketing campaigns",
        apiPath: "/marketing/campaigns",
      },
      {
        key: "content-requests",
        title: "Content Requests",
        description: "AI generation requests",
        apiPath: "/marketing/content-requests",
      },
      {
        key: "content",
        title: "Generated Content",
        description: "Drafts and scored content",
        apiPath: "/marketing/content",
      },
      {
        key: "research",
        title: "Research",
        description: "Topic research reports",
        apiPath: "/marketing/research",
      },
      {
        key: "trends",
        title: "Trends",
        description: "Trend discovery",
        apiPath: "/marketing/trends",
      },
      {
        key: "brand-voices",
        title: "Brand kit",
        description: "Logo, colors, fonts, and voice",
        apiPath: "/marketing/brand-voices",
      },
      {
        key: "platforms",
        title: "Platforms",
        description: "Channel catalog",
        apiPath: "/marketing/platforms",
      },
      {
        key: "social-accounts",
        title: "Social Accounts",
        description: "Connected social accounts",
        apiPath: "/marketing/social-accounts",
      },
      {
        key: "calendar",
        title: "Calendar",
        description: "Publishing calendar",
        apiPath: "/marketing/calendar",
      },
      {
        key: "competitors",
        title: "Competitors",
        description: "Competitor watchlist",
        apiPath: "/marketing/competitors",
      },
      {
        key: "publish-jobs",
        title: "Publish Jobs",
        description: "Outbound publish queue",
        apiPath: "/marketing/publish-jobs",
      },
      {
        key: "pillars",
        title: "Content Pillars",
        description: "Strategic content themes",
        apiPath: "/marketing/pillars",
      },
      {
        key: "tasks",
        title: "Tasks",
        description: "Nested campaign tasks",
        apiPath: "/marketing/tasks",
      },
    ],
  },
  {
    key: "analytics",
    title: "Analytics",
    description:
      "BI - dashboards, widgets, reports, schedules, datasets, metrics, KPIs, dimensions, alerts, subscriptions, exports, and imports.",
    href: "/analytics",
    group: "operations",
    icon: "analytics",
    resources: [
      {
        key: "dashboards",
        title: "Dashboards",
        description: "Executive & operational dashboards",
        apiPath: "/analytics/dashboards",
      },
      {
        key: "dashboard-widgets",
        title: "Widgets",
        description: "Dashboard widgets / tiles",
        apiPath: "/analytics/dashboard-widgets",
      },
      {
        key: "reports",
        title: "Reports",
        description: "Operational & management reports",
        apiPath: "/analytics/reports",
      },
      {
        key: "report-schedules",
        title: "Report Schedules",
        description: "Scheduled report delivery",
        apiPath: "/analytics/report-schedules",
      },
      {
        key: "datasets",
        title: "Datasets",
        description: "Analytical datasets",
        apiPath: "/analytics/datasets",
      },
      {
        key: "metrics",
        title: "Metrics",
        description: "Metric definitions",
        apiPath: "/analytics/metrics",
      },
      {
        key: "kpis",
        title: "KPIs",
        description: "KPI engine definitions",
        apiPath: "/analytics/kpis",
      },
      {
        key: "dimensions",
        title: "Dimensions",
        description: "Dataset dimensions",
        apiPath: "/analytics/dimensions",
      },
      {
        key: "alert-rules",
        title: "Alert Rules",
        description: "Threshold alert rules",
        apiPath: "/analytics/alert-rules",
      },
      {
        key: "subscriptions",
        title: "Subscriptions",
        description: "Dashboard / report subscriptions",
        apiPath: "/analytics/subscriptions",
      },
      {
        key: "data-exports",
        title: "Data Exports",
        description: "Export jobs",
        apiPath: "/analytics/data-exports",
      },
      {
        key: "data-imports",
        title: "Data Imports",
        description: "Import jobs",
        apiPath: "/analytics/data-imports",
      },
    ],
  },
  {
    key: "ecommerce",
    title: "Ecommerce",
    description:
      "Omnichannel commerce - stores, channels, listings, carts, orders, payments, shipments, returns, coupons, promotions, and marketplace connectors.",
    href: "/ecommerce",
    group: "operations",
    icon: "ecommerce",
    resources: [
      {
        key: "stores",
        title: "Stores",
        description: "Online storefronts",
        apiPath: "/ecommerce/stores",
      },
      {
        key: "sales-channels",
        title: "Sales Channels",
        description: "Website / marketplace channels",
        apiPath: "/ecommerce/sales-channels",
      },
      {
        key: "product-listings",
        title: "Product Listings",
        description: "Channel catalog listings",
        apiPath: "/ecommerce/product-listings",
      },
      {
        key: "customer-carts",
        title: "Carts",
        description: "Customer shopping carts",
        apiPath: "/ecommerce/customer-carts",
      },
      {
        key: "orders",
        title: "Orders",
        description: "Channel orders",
        apiPath: "/ecommerce/orders",
      },
      {
        key: "payments",
        title: "Payments",
        description: "Gateway payments",
        apiPath: "/ecommerce/payments",
      },
      {
        key: "shipments",
        title: "Shipments",
        description: "Fulfillment shipments",
        apiPath: "/ecommerce/shipments",
      },
      {
        key: "return-requests",
        title: "Return Requests",
        description: "Customer returns",
        apiPath: "/ecommerce/return-requests",
      },
      {
        key: "coupons",
        title: "Coupons",
        description: "Discount coupons",
        apiPath: "/ecommerce/coupons",
      },
      {
        key: "promotions",
        title: "Promotions",
        description: "Promotional campaigns",
        apiPath: "/ecommerce/promotions",
      },
      {
        key: "marketplace-connectors",
        title: "Marketplace Connectors",
        description: "Marketplace bindings",
        apiPath: "/ecommerce/marketplace-connectors",
      },
    ],
  },
];

export function getModule(key: string): ErpModule | undefined {
  return erpModules.find((m) => m.key === key);
}

export function getResource(moduleKey: string, resourceKey: string): ModuleResource | undefined {
  return getModule(moduleKey)?.resources.find((r) => r.key === resourceKey);
}

export function getModulesByGroup(group: ErpModule["group"]): ErpModule[] {
  return erpModules.filter((m) => m.group === group);
}
