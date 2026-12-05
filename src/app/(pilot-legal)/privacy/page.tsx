import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Pronto Pilot Privacy Policy" };

export default function PilotPrivacyPage() {
  return (
    <>
      <h1>Pronto Pilot Privacy Policy</h1>
      <p>Pronto helps participating businesses answer and manage Instagram direct messages. This policy covers the private Instagram messaging pilot.</p>
      <section>
        <h2>What we collect</h2>
        <p>
          We collect workspace contacts and sign-in details, business information supplied by the merchant, and the account identifiers and permissions used to connect Instagram. When you message a participating business, Pronto may receive your Instagram identifier, profile information Meta makes available, message content and timestamps. Pronto also records service usage, delivery status and security and support activity.
        </p>
      </section>
      <section>
        <h2>How we use it</h2>
        <p>
          We use this information to connect accounts, operate and secure workspaces, generate and deliver replies, flag conversations for the business to handle, and investigate service issues. Approved Pronto support staff may view a conversation when investigating a support request. The participating business handles its customer relationship and can answer questions about its own use of your information.
        </p>
      </section>
      <section>
        <h2>Who receives it</h2>
        <p>
          The participating business can see conversations for its account. Meta provides the Instagram connection and delivers messages. Pronto uses Render for hosting and Neon for database storage. When automated replies are enabled, Groq processes relevant messages and business information to generate replies. These services may process data outside Singapore. Pronto may also disclose information where legally required.
        </p>
      </section>
      <section>
        <h2>How long we keep it</h2>
        <p>
          We retain information for the purposes above and under the retention arrangements agreed with the participating business. Legal obligations and backup cycles can affect when copies are removed. Disconnecting Instagram removes Pronto’s saved connection credentials and stops the connection. Existing conversation records are handled separately.
        </p>
      </section>
      <section>
        <h2>Your choices and requests</h2>
        <p>
          Contact the business or Pronto to ask about your data, request access or correction, or withdraw consent where applicable. See <Link className="text-link underline" href="/data-deletion">how to request deletion from Pronto</Link>.
        </p>
      </section>
    </>
  );
}
