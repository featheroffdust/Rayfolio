import { Check, Copy } from "lucide-react";
import { memo, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [rehypeKatex];

interface MarkdownMessageProps {
  content: string;
  onInlinePageClick?: (page: number) => void;
}

/**
 * Normalize `\[...\]` / `\(...\)` LaTeX delimiters and convert inline page
 * citations like `[P10]` or `[P7, P11]` outside code/math spans into clickable
 * `#cite-page-N` anchors.
 */
function preprocessMarkdown(raw: string, enablePageLinks: boolean): string {
  const latexNormalized = raw
    .replace(
      /\\\[([\s\S]*?)\\\]/g,
      (_, expr: string) => `\n$$\n${expr.trim()}\n$$\n`
    )
    .replace(/\\\(([^\n]*?)\\\)/g, (_, expr: string) => `$${expr.trim()}$`);

  if (!enablePageLinks) return latexNormalized;

  const protectedPattern =
    /(```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g;
  const parts = latexNormalized.split(protectedPattern);

  return parts
    .map((segment, idx) => {
      // Odd indices are matched code/math blocks: keep verbatim
      if (idx % 2 === 1) return segment;

      // 1. Convert `【原文依据 p.4】` / `【原文依据 p.4, p.6】` into clickable `#cite-page-N` links
      let updated = segment.replace(
        /【原文依据\s*(?:[Pp]\.?\s*\d{1,4})(?:(?:\s*[,，、/\-–~]\s*(?:[Pp]\.?\s*)?\d{1,4})+)?】/g,
        (fullMatch) => {
          const pages = Array.from(
            fullMatch.matchAll(/(?:[Pp]\.?\s*)?(\d{1,4})/g)
          ).map((m) => Number.parseInt(m[1], 10));
          if (pages.length === 0) return fullMatch;
          const links = pages.map((p) => `[p.${p}](#cite-page-${p})`).join(" ");
          return `【原文依据 ${links}】`;
        }
      );

      // 2. Convert `[P10]`, `[p.4]`, `[p. 4, p. 6]`, `[P7, P11]` (excluding existing markdown links)
      updated = updated.replace(
        /\[([Pp])(\.?\s*)(\d{1,4})(?:(?:\s*[,，、/\-–~]\s*(?:[Pp]\.?\s*)?\d{1,4})+)?\](?!\()/g,
        (fullMatch, prefixChar: string, dotPart: string) => {
          const isLowerDot =
            prefixChar === "p" || dotPart.trimStart().startsWith(".");
          const pages = Array.from(
            fullMatch.matchAll(/(?:[Pp]\.?\s*)?(\d{1,4})/g)
          ).map((m) => Number.parseInt(m[1], 10));
          if (pages.length === 0) return fullMatch;
          const links = pages
            .map((p) =>
              isLowerDot
                ? `[p.${p}](#cite-page-${p})`
                : `[P${p}](#cite-page-${p})`
            )
            .join(", ");
          return isLowerDot ? `[${links}]` : links;
        }
      );

      // 3. Convert bare `| p.4 |` page cells inside Markdown tables into clickable pills
      updated = updated.replace(
        /(\|\s*)[Pp]\.\s*(\d{1,4})(\s*(?=\|))/g,
        (_, lead: string, pageStr: string, trail: string) =>
          `${lead}[p.${pageStr}](#cite-page-${pageStr})${trail}`
      );

      return updated;
    })
    .join("");
}

function CodeBlock({
  language,
  code,
}: {
  language: string;
  code: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="my-2 rounded-md border border-border overflow-hidden bg-surface">
      <div className="flex items-center justify-between px-2.5 py-1 border-b border-border bg-surface-muted text-[10.5px] font-mono text-muted-foreground">
        <span>{language || "code"}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
          title="复制代码"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-600" />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-2.5 font-mono text-[11.5px] leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function MarkdownMessageInner({
  content,
  onInlinePageClick,
}: MarkdownMessageProps) {
  const onInlinePageClickRef = useRef(onInlinePageClick);
  onInlinePageClickRef.current = onInlinePageClick;
  const enableLinks = Boolean(onInlinePageClick);

  const processed = useMemo(
    () => preprocessMarkdown(content, enableLinks),
    [content, enableLinks]
  );

  return (
    <div className="space-y-2 text-[12.5px] font-normal tracking-[0.02em] leading-relaxed text-foreground break-words">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={{
          h1: ({ children }) => (
            <h1 className="text-sm font-semibold text-selected-foreground pt-1">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="text-[13px] font-semibold text-selected-foreground pt-1">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-xs font-semibold text-selected-foreground pt-0.5">
              {children}
            </h3>
          ),
          p: ({ children }) => <p className="leading-relaxed">{children}</p>,
          ul: ({ children }) => (
            <ul className="list-disc pl-4 space-y-1">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal pl-4 space-y-1">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-primary/60 pl-2.5 text-muted-foreground">
              {children}
            </blockquote>
          ),
          a: ({ href, children }) => {
            if (href?.startsWith("#cite-page-") && onInlinePageClickRef.current) {
              const pageNum = Number.parseInt(
                href.replace("#cite-page-", ""),
                10
              );
              if (!Number.isNaN(pageNum) && pageNum > 0) {
                return (
                  <button
                    type="button"
                    onClick={() => onInlinePageClickRef.current?.(pageNum)}
                    title={`点击定位到 PDF 第 ${pageNum} 页`}
                    className="inline-flex items-center rounded bg-softblue-bg border border-softblue-border/75 px-1.5 py-0.5 mx-0.5 font-mono text-[10.5px] font-medium text-softblue-fg hover:bg-softblue-hover transition-colors align-baseline"
                  >
                    {children}
                  </button>
                );
              }
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                className="text-link-foreground hover:text-primary underline underline-offset-2 transition-colors"
              >
                {children}
              </a>
            );
          },
          table: ({ children }) => (
            <div className="overflow-x-auto my-1.5">
              <table className="w-full border-collapse border border-border text-[11.5px]">
                {children}
              </table>
            </div>
          ),
          th: ({ children }) => (
            <th className="border border-border bg-muted px-2 py-1 text-left font-medium">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border border-border px-2 py-1">{children}</td>
          ),
          code: ({ className, children, ...props }) => {
            const match = /language-([\w-]+)/.exec(className || "");
            const rawText = String(children).replace(/\n$/, "");
            const isBlock = Boolean(match) || rawText.includes("\n");
            if (isBlock) {
              return <CodeBlock language={match?.[1] ?? ""} code={rawText} />;
            }
            return (
              <code
                className="rounded bg-muted px-1 py-0.5 font-mono text-[11.5px] text-foreground"
                {...props}
              >
                {children}
              </code>
            );
          },
          pre: ({ children }) => <>{children}</>,
        }}
      >
        {processed}
      </ReactMarkdown>
    </div>
  );
}

export const MarkdownMessage = memo(
  MarkdownMessageInner,
  (prev, next) =>
    prev.content === next.content &&
    Boolean(prev.onInlinePageClick) === Boolean(next.onInlinePageClick)
);
