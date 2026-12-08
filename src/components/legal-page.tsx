import type { ReactNode } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { Brand } from "@/components/brand";
import { LegalLinks } from "@/components/legal-links";
import styles from "./legal-page.module.css";
export function LegalPage({
  title,
  children,
  updated = "November 7, 2026",
}: {
  title: string;
  children: ReactNode;
  updated?: string;
}) {
  return (
    <main className="practice-page">
      <div className="practice-shell">
        <header className="practice-nav">
          <Brand />
          <ThemeToggle />
        </header>
        <article className={`practice-surface ${styles.content}`}>
          <h1>{title}</h1>
          <p>Updated {updated}</p>
          {children}
        </article>
        <LegalLinks />
      </div>
    </main>
  );
}
