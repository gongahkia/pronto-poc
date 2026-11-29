import { requireConsoleOperator } from "@/lib/operator-console-auth";
import { Panel } from "@/components/admin/primitives";
import { ActionForm, Field } from "@/components/admin/action-form";
export default async function NewBusinessPage() {
  await requireConsoleOperator();
  return (
    <>
      <h1 className="text-2xl font-semibold">Add a pilot business</h1>
      <div className="max-w-2xl">
        <Panel
          title="Business workspace"
          description="Creates a draft workspace. Configure its pilot limits and invite its owner next. Customer replies require separate approval and activation."
        >
          <ActionForm
            endpoint="/api/operator/clients"
            label="Create draft business"
            redirectCreated
          >
            <Field name="name" label="Business / outlet name" />
            <Field
              name="slug"
              label="Workspace slug (optional)"
              required={false}
            />
            <Field name="vertical" label="Industry" value="restaurant" />
            <input type="hidden" name="planTier" value="pilot" />
          </ActionForm>
        </Panel>
      </div>
    </>
  );
}
