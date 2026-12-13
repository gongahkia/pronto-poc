"use client";
// First-pass UI for the Do's and Don'ts document; Keith owns the final design.
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { DOS_AND_DONTS_MAX } from "@/lib/self-serve/catalog";
import { useWorkspace, api } from "./workspace";

export function DosAndDonts() {
  const { state, busy, run } = useWorkspace();
  const settings = state.settings!;
  const saved = settings.dos_and_donts ?? "";
  const [draft, setDraft] = useState(saved);
  const changed = draft.trim() !== saved.trim();
  return (
    <section className="ss-panel" aria-labelledby="ss-dos-and-donts">
      <div className="ss-inline">
        <span className="ss-icon">
          <ShieldCheck size={18} />
        </span>
        <h2 id="ss-dos-and-donts">Do’s and Don’ts</h2>
      </div>
      <p className="ss-muted">
        When a customer asks something your rules don’t cover, or two rules
        disagree, Pronto quietly hands the conversation to you and you reply in
        Instagram. The customer isn’t told. Use this list for anything else
        Pronto should always pass to you, or never say. Write one line each.
      </p>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          await run(
            () =>
              api("/settings", "PATCH", {
                version: settings.version,
                dos_and_donts: draft,
              }),
            "Do’s and Don’ts saved.",
          );
        }}
      >
        <label className="ss-field">
          One line each
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={DOS_AND_DONTS_MAX}
            rows={8}
            placeholder={
              "- Always hand over questions about wedding events.\n- Never mention our sister outlet.\n- Always hand over bookings for more than 10 people."
            }
          />
        </label>
        <div className="ss-actions">
          {changed && (
            <button
              type="button"
              className="ss-secondary"
              disabled={busy}
              onClick={() => setDraft(saved)}
            >
              Undo changes
            </button>
          )}
          <button className="ss-primary" disabled={busy || !changed}>
            Save
          </button>
        </div>
      </form>
      {state.ownerAlerts && (
        <div className="ss-row">
          <div>
            <h3>Email me when Pronto hands over</h3>
            <p className="ss-muted">
              {state.ownerAlerts.email_enabled
                ? state.ownerAlerts.recipients.length
                  ? `Sent to ${state.ownerAlerts.recipients.join(", ")}, and again if it is still waiting after an hour.`
                  : "No owner account email can receive alerts yet. Ask Pronto to check your account."
                : "Handed-over conversations are listed in Conversations."}
            </p>
          </div>
          <button
            className="ss-toggle"
            role="switch"
            aria-checked={state.ownerAlerts.email_enabled}
            aria-label="Email me when Pronto hands over"
            disabled={busy}
            onClick={() =>
              run(
                () =>
                  api("/settings", "PATCH", {
                    version: settings.version,
                    owner_email_alerts: !state.ownerAlerts!.email_enabled,
                  }),
                state.ownerAlerts!.email_enabled
                  ? "Handover emails turned off."
                  : "Handover emails turned on.",
              )
            }
          >
            <span />
          </button>
        </div>
      )}
    </section>
  );
}
