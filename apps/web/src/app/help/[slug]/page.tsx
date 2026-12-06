import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { IconArrowLeft } from "@desiauction/ui";

import { env } from "../../../env";
import { JsonLd } from "../../../components/seo/json-ld";
import { breadcrumbJsonLd, faqPageJsonLd, techArticleJsonLd } from "../../../server/seo/json-ld";
import { FAQS, HELP_ARTICLES, helpArticle, helpCategory } from "../../../content/help";
import { PageBody, PageHero } from "../../../components/public/public-kit";
import { ArticleView } from "../article-view";
import "../../content.css";

// Static generation for every article slug plus the FAQ page.
export function generateStaticParams(): { slug: string }[] {
  return [...HELP_ARTICLES.map((article) => ({ slug: article.slug })), { slug: "faq" }];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  if (slug === "faq") {
    return {
      title: "FAQ · Help",
      description: "Frequently asked questions about running a player auction on DesiAuction.",
      alternates: { canonical: `${env.PUBLIC_BASE_URL}/help/faq` },
    };
  }
  const article = helpArticle(slug);
  if (article === undefined) {
    return { title: "Help" };
  }
  return {
    title: article.seoTitle ?? `${article.title} · Help`,
    description: article.summary,
    alternates: { canonical: `${env.PUBLIC_BASE_URL}/help/${slug}` },
  };
}

/**
 * PX-10 P-03 — a help article, or the FAQ (a task-titled prose page). Unknown
 * slugs render the branded 404 (the invalid-route guarantee). Public, no auth.
 */
export default async function HelpArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  const base = env.PUBLIC_BASE_URL;
  if (slug === "faq") {
    return (
      <main className="content-page">
        {/* Every question and answer below is rendered in full, so it may be marked up. */}
        <JsonLd
          data={[
            faqPageJsonLd(FAQS),
            breadcrumbJsonLd(base, [
              { name: "Help", path: "/help" },
              { name: "FAQ", path: "/help/faq" },
            ]),
          ]}
        />
        <PageHero
          size="compact"
          eyebrow={
            <Link href="/help" className="article-back no-print">
              <IconArrowLeft size={16} className="icon-lead" /> All help
            </Link>
          }
          title={
            <>
              Frequently asked <em>questions</em>
            </>
          }
        />
        <PageBody>
          <div className="content-section">
            {FAQS.map((faq) => (
              <details key={faq.question} className="faq-item">
                <summary>{faq.question}</summary>
                <p>{faq.answer}</p>
              </details>
            ))}
          </div>
        </PageBody>
      </main>
    );
  }

  const article = helpArticle(slug);
  if (article === undefined) {
    notFound();
  }
  const category = helpCategory(article.category);
  const path = `/help/${article.slug}`;
  return (
    <>
      <JsonLd
        data={[
          techArticleJsonLd({
            base,
            path,
            headline: article.title,
            description: article.summary,
            dateModified: article.updatedOn,
          }),
          breadcrumbJsonLd(base, [
            { name: "Help", path: "/help" },
            ...(category === undefined
              ? []
              : [{ name: category.title, path: `/help/category/${category.slug}` }]),
            { name: article.title, path },
          ]),
        ]}
      />
      <ArticleView
        title={article.title}
        meta={`${category?.title ?? "Help"} · ${String(article.readMinutes)} min read`}
        blocks={article.blocks}
      />
    </>
  );
}
