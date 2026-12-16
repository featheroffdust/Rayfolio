import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PaperBlock } from "@/services/api";
import type { PageJumpRequest } from "./PdfReader";
import { cn } from "@/lib/utils";

interface Props {
  fullResults: Map<number, PaperBlock[]>;
  mode: "双语" | "译文";
  active: boolean;
  jump: PageJumpRequest | null;
  zoom: number;
  onVisible: (page: number) => void;
  onOriginal: (block: PaperBlock) => void;
  onDismissOutlineFocus: () => void;
}

function matchOutline(blocks: PaperBlock[], jump: PageJumpRequest) {
  const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const title = normalize(jump.outlineTitle ?? "");
  const rect = jump.centerRect;
  let best = 0;
  let id: string | undefined;
  for (const block of blocks) {
    if (block.block_type === "formula_or_noise") continue;
    const text = normalize(block.text);
    // A PDF block may contain both a section title and its first subsection.
    let score = title && text === title ? 6 : title && text.includes(title) ? 4 : 0;
    if (rect) {
      const [x0, y0, x1, y1] = block.norm_bbox;
      const x = rect.x + rect.w / 2;
      const y = rect.y + rect.h / 2;
      const distance = Math.hypot(Math.max(x0 - x, x - x1, 0), Math.max(y0 - y, y - y1, 0));
      score += 1 / (1 + 100 * distance);
    }
    if (score > best) {
      best = score;
      id = block.id;
    }
  }
  return id;
}

function matchSelection(blocks: PaperBlock[], selection: NonNullable<PageJumpRequest["selection"]>) {
  const normalize = (s: string) => s.replace(/[\s\u00ad-]/g, "").toLowerCase();
  const needle = normalize(selection.text);
  let best = 0;
  let id: string | undefined;
  for (const block of blocks) {
    const [x0, y0, x1, y1] = block.norm_bbox;
    const text = normalize(block.text);
    const overlap = selection.rects.reduce((sum, r) => {
      const w = Math.max(0, Math.min(x1, r.x + r.w) - Math.max(x0, r.x));
      const h = Math.max(0, Math.min(y1, r.y + r.h) - Math.max(y0, r.y));
      return sum + w * h;
    }, 0);
    const score = overlap + (needle && text.includes(needle) ? 1 : 0);
    if (score > best) {
      best = score;
      id = block.id;
    }
  }
  return id;
}

const Paragraph = memo(function Paragraph({ block, mode, onOriginal, focusSeq }: Pick<Props, "mode" | "onOriginal"> & {
  block: PaperBlock;
  focusSeq?: number;
}) {
  const [open, setOpen] = useState(false);
  const noise = block.block_type === "formula_or_noise";
  const translated = block.translated_text;
  return (
    <article
      data-block-id={block.id}
      className={cn(
        "relative rounded-md px-2 py-2 pr-14 [overflow-wrap:anywhere]",
        block.block_type === "heading" && "mt-3 text-[1.16em] font-semibold",
        block.block_type === "caption" && "text-[0.9em]"
      )}
    >
      {focusSeq !== undefined && (
        <div
          key={focusSeq}
          aria-hidden="true"
          data-testid="outline-heading-spotlight"
          className="apple-glass-heading-spotlight pointer-events-none absolute inset-0"
        />
      )}
      <button
        type="button"
        className="absolute right-1 top-2 rounded px-1 text-xs font-normal text-primary hover:bg-muted"
        onClick={() => onOriginal(block)}
      >
        ↗ 原文
      </button>
      {block.cells ? (
        <div className="max-w-full overflow-x-auto">
          <table className="w-full border-collapse text-left text-[0.92em] leading-relaxed">
            {block.cells.map((row, i) => {
              const Group = i === 0 ? "thead" : "tbody";
              const Cell = i === 0 ? "th" : "td";
              return (
                <Group key={i}>
                  <tr className={i === 0 ? "bg-muted font-semibold" : ""}>
                    {row.map((source, j) => {
                      const value = block.translated_cells?.[i]?.[j] ?? source;
                      return (
                        <Cell key={j} scope={i === 0 ? "col" : undefined}
                          className="min-w-[7em] border border-border px-3 py-2 align-top [overflow-wrap:normal]">
                          {mode === "双语" && source !== value && (
                            <div lang="en" className="mb-1 text-muted-foreground">{source}</div>
                          )}
                          {value}
                        </Cell>
                      );
                    })}
                  </tr>
                </Group>
              );
            })}
          </table>
        </div>
      ) : noise ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="h-px flex-1 bg-border" />公式或图表<span className="h-px flex-1 bg-border" />
        </div>
      ) : (
        <>
          {(mode === "双语" || open) && (
            <p lang="en" className="mb-1.5 text-[0.95em] leading-relaxed text-muted-foreground">
              {block.text}
            </p>
          )}
          {mode === "译文" ? (
            <button
              type="button"
              aria-expanded={open}
              title="展开或收起英文原段"
              className="block w-full text-left leading-loose hover:bg-muted/50 rounded"
              onClick={() => setOpen(!open)}
            >
              {translated}
            </button>
          ) : (
            <p className="leading-loose">{translated}</p>
          )}
        </>
      )}
    </article>
  );
});

export function TranslationReader({
  mode,
  active,
  jump,
  zoom,
  onVisible,
  onOriginal,
  onDismissOutlineFocus,
  fullResults: pages,
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  const report = useRef(onVisible);
  report.current = onVisible;
  const original = useRef(onOriginal);
  original.current = onOriginal;
  const showOriginal = useCallback((block: PaperBlock) => original.current(block), []);
  const count = pages.size;

  const outlineBlocks = active && jump?.outlineTitle ? pages.get(jump.page) : undefined;
  const outlineId = jump && outlineBlocks ? matchOutline(outlineBlocks, jump) : undefined;
  const manualScroll = useRef<number>();
  const lastMode = useRef<Props["mode"]>();

  // Follow explicit navigation without overriding manual scrolling.
  useLayoutEffect(() => {
    const el = root.current;
    if (!active || !el || !count) return;
    const resume = jump?.resumeTranslation && lastMode.current === mode;
    lastMode.current = mode;
    if (!jump || resume) return;
    if (outlineId && manualScroll.current === jump.seq) return;
    const page = el.querySelector<HTMLElement>(`[data-page="${jump.page}"]`);
    if (!page) return;
    const id = outlineId ?? (jump.selection && matchSelection(pages.get(jump.page) ?? [], jump.selection));
    const block = id ? page.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"]`) : null;
    const target = block ?? page;
    // Keep the block's own page active even for a heading at the top of a page.
    const pageTop = page.getBoundingClientRect().top;
    const withinPage = target.getBoundingClientRect().top - pageTop;
    const offset = block ? Math.max(12, (el.clientHeight - target.offsetHeight) / 2) : 8;
    const top = el.scrollTop + pageTop - el.getBoundingClientRect().top + Math.max(-8, withinPage - offset);
    el.scrollTo({ top, behavior: block ? "smooth" : "auto" });
    if (block && !outlineId) {
      block.classList.add("paper-anchor-flash");
      return () => block.classList.remove("paper-anchor-flash");
    }
  }, [active, jump, count, outlineId, outlineBlocks, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = root.current;
    if (!active || !el || !count) return;
    const visible = new Set<HTMLElement>();
    let timer: number;
    const settle = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const y = el.getBoundingClientRect().top + Math.min(80, el.clientHeight * 0.2);
        const distance = (node: HTMLElement) => {
          const box = node.getBoundingClientRect();
          return Math.max(box.top - y, y - box.bottom, 0);
        };
        const nearest = [...visible].sort((a, b) => distance(a) - distance(b))[0];
        if (!nearest) return;
        const n = Number(nearest.dataset.page);
        report.current(n);
      }, 160);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const node = entry.target as HTMLElement;
          if (entry.isIntersecting) visible.add(node);
          else visible.delete(node);
        }
        settle();
      },
      { root: el }
    );
    el.querySelectorAll("section[data-page]").forEach((node) => observer.observe(node));
    el.addEventListener("scroll", settle);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", settle);
      window.clearTimeout(timer);
    };
  }, [active, count]);

  return (
    <div
      ref={root}
      aria-hidden={!active}
      className={cn(
        "translation-reader pdf-scroll-container relative col-start-2 row-start-1 min-h-0 min-w-0 overflow-auto px-3 py-4 text-foreground transition-colors duration-200",
        !active && "invisible"
      )}
      onMouseDown={jump?.outlineTitle ? onDismissOutlineFocus : undefined}
      onWheel={() => {
        manualScroll.current = jump?.seq;
      }}
      onTouchMove={() => {
        manualScroll.current = jump?.seq;
      }}
      style={{ fontSize: (15 * zoom) / 100 }}
    >
      {Array.from(pages, ([n, blocks]) => (
        <section
          key={n}
          data-page={n}
          style={{ contentVisibility: "auto", containIntrinsicSize: "auto 1800px" }}
          className="mx-auto mb-4 min-h-[50%] max-w-3xl rounded-lg border border-border bg-surface px-4 py-5 shadow-sm"
        >
          <header className="mb-2 border-b border-border pb-2 text-xs text-muted-foreground">
            第 {n} 页 / 共 {count} 页
          </header>
          {blocks.map((block) => (
            <Paragraph
              key={block.id}
              block={block}
              mode={mode}
              focusSeq={block.id === outlineId ? jump?.seq : undefined}
              onOriginal={showOriginal}
            />
          ))}
        </section>
      ))}
    </div>
  );
}
