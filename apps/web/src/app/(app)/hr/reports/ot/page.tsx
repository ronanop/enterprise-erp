import { redirect } from "next/navigation";

export default function OtReportRedirectPage() {
  redirect("/hr/reports/leave-ot?tab=ot");
}
