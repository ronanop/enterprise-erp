import { redirect } from "next/navigation";

export default function LeaveRequestReportRedirectPage() {
  redirect("/hr/reports/leave-ot?tab=leave");
}
