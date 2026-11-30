"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { AuthCardShell } from "@/components/auth/auth-card-shell";

export default function ForgotPasswordPage() {
  return (
    <AuthCardShell
      title="Password reset"
      description="Self-service password reset is disabled. Contact your ERP administrator to receive a temporary password."
      footer={
        <Link
          href="/login"
          className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-primary underline-offset-2 transition-colors duration-200 hover:underline focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-3.5" />
          Back to sign in
        </Link>
      }
    >
      <p className="text-sm text-muted-foreground">
        Ask an ERP admin to open Organization → Users and issue a temporary password for your
        account. You will be prompted to change it after you sign in.
      </p>
    </AuthCardShell>
  );
}
