import { WorkplaceStack } from "@/components/WorkplaceStack";

export default function MyJobsLayout() {
  return (
    <WorkplaceStack
      screens={[
        { name: "index", title: "My Jobs" },
        { name: "[id]", title: "Job" },
      ]}
    />
  );
}
