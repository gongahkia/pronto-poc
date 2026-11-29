import { requireConsoleOperator } from "@/lib/operator-console-auth";
import { consoleOperators } from "@/lib/operator-console";
import { Panel, dateLabel } from "@/components/admin/primitives";
import { ActionForm, Field } from "@/components/admin/action-form";
export default async function OperatorsPage() {
  const actor = await requireConsoleOperator();
  const operators = await consoleOperators(actor);
  return (
    <>
      <h1 className="text-2xl font-semibold">Pronto team</h1>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel
          title="Operator accounts"
          description="Operators can administer every business. Business inbox access uses a separate authorized business account."
        >
          {operators.map((user) => (
            <div key={user.id} className="border-b border-line pb-3">
              <p className="font-medium">{user.name}</p>
              <p className="break-all text-sm text-muted">{user.email}</p>
              <p className="text-xs text-muted">
                Added {dateLabel(user.created_at)}
              </p>
            </div>
          ))}
        </Panel>
        <Panel
          title="Add an operator"
          description="Create a separate account for each founder. Give the initial password to that person through your private password manager."
        >
          <ActionForm
            endpoint="/api/operator/console"
            json
            values={{ action: "create_operator" }}
            label="Create operator"
            confirm="This account will have administration access to every business. Continue?"
          >
            <Field name="name" label="Name" />
            <Field name="email" type="email" label="Email" />
            <Field
              name="password"
              type="password"
              label="Initial password (at least 16 characters)"
            />
          </ActionForm>
        </Panel>
      </div>
    </>
  );
}
