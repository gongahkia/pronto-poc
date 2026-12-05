import Link from "next/link";
import { notFound } from "next/navigation";
import { pilotPrivacyPublication } from "@/lib/pilot-privacy";

export const dynamic = "force-dynamic";

export default function PilotLegalLayout({ children }: { children: React.ReactNode }) {
  const publication = pilotPrivacyPublication();
  if (!publication) notFound();

  return (
    <main className="mx-auto w-full max-w-3xl space-y-8 px-5 py-12 text-foreground sm:px-8">
      <nav aria-label="Pronto pilot policies" className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <Link className="text-link underline" href="/privacy">Privacy policy</Link>
        <Link className="text-link underline" href="/data-deletion">Data deletion</Link>
      </nav>
      <article className="space-y-6 leading-relaxed [&_h1]:text-3xl [&_h1]:font-semibold [&_h2]:text-xl [&_h2]:font-semibold [&_section]:space-y-2">
        {children}
        <section>
          <h2>Privacy contact</h2>
          <p>
            Pronto’s pilot is operated by {publication.operator}. Email{" "}
            <a className="text-link underline" href={`mailto:${publication.email}`}>{publication.email}</a>{" "}
            for privacy questions or requests.
          </p>
        </section>
      </article>
    </main>
  );
}
