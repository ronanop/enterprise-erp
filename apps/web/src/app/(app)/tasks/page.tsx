"use client";

import { Suspense } from "react";

import { WorkplaceTasksPage } from "@/components/tasks/workplace-tasks-page";

export default function TasksRoutePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[40vh] items-center justify-center text-sm text-muted-foreground">
          Loading tasks…
        </div>
      }
    >
      <WorkplaceTasksPage />
    </Suspense>
  );
}
