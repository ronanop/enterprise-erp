/** Server-side list sort for All Assets / Asset Assignments — employee name only. */
export const ASSET_LIST_SORT_OPTIONS = [
  { value: "assignee_asc", label: "Employee A–Z" },
  { value: "assignee_desc", label: "Employee Z–A" },
] as const;

export type AssetListSortValue = (typeof ASSET_LIST_SORT_OPTIONS)[number]["value"];

export const DEFAULT_ASSET_LIST_SORT: AssetListSortValue = "assignee_asc";
