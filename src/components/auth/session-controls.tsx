// Plain HTML forms (no client JavaScript): change password and sign out of every device.
const passwordMessages: Record<string, string> = {
  changed: "Password changed. Your other devices were signed out.",
  wrong: "Current password is incorrect.",
  invalid: "Choose a new password of 12–128 characters that differs from the current one.",
  throttled: "Too many attempts. Wait a few minutes and try again.",
};

export function SessionControls({
  returnTo, passwordStatus, buttonClassName, fieldClassName,
}: {
  returnTo: string;
  passwordStatus?: string;
  buttonClassName: string;
  fieldClassName: string;
}) {
  const message = passwordStatus ? passwordMessages[passwordStatus] : undefined;
  return (
    <div className="space-y-6">
      <form action="/api/auth/password" method="post" className="space-y-3">
        <input type="hidden" name="next" value={returnTo} />
        <h3 className="font-medium">Change password</h3>
        <label className={fieldClassName}>
          Current password
          <input name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} />
        </label>
        <label className={fieldClassName}>
          New password (12–128 characters)
          <input name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} />
        </label>
        {message && <p role="status" className="text-sm">{message}</p>}
        <button className={buttonClassName}>Change password</button>
      </form>
      <form action="/api/auth/sessions" method="post" className="space-y-2">
        <h3 className="font-medium">Sign out of all devices</h3>
        <p className="text-sm opacity-80">
          Ends every session for your account, including this one, the CLI and any device you no longer have.
        </p>
        <button className={buttonClassName}>Sign out of all devices</button>
      </form>
    </div>
  );
}
