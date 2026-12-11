/** PRONTO_OPERATOR_MFA_REQUIRED=1/0 wins; otherwise required when PRONTO_ENVIRONMENT is staging or production. */
export function operatorMfaRequired(): boolean {
  const configured = process.env.PRONTO_OPERATOR_MFA_REQUIRED;
  if (configured === "1") return true;
  if (configured === "0") return false;
  return ["staging", "production"].includes(process.env.PRONTO_ENVIRONMENT ?? "");
}
