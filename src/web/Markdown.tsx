// Text agents and the owner write on cards, shown as Markdown: headings, lists, code, links,
// tables. Styled with the page's tokens; raw HTML in the text is shown as text, never run.
import Markdown_ from "react-markdown";
import remarkGfm from "remark-gfm";
import { cx } from "@/utils/cx";

const styles = cx(
  "grid gap-2 text-body-regular wrap-anywhere text-text-primary",
  "[&_h1]:text-headline-semibold [&_h2]:text-headline-semibold [&_h3]:text-body-semibold [&_h4]:text-body-semibold",
  "[&_h1,&_h2,&_h3,&_h4]:mt-2 [&_h1,&_h2,&_h3,&_h4]:first:mt-0",
  "[&_ul]:grid [&_ul]:list-disc [&_ul]:gap-1 [&_ul]:ps-5 [&_ol]:grid [&_ol]:list-decimal [&_ol]:gap-1 [&_ol]:ps-5",
  "[&_li>ul,&_li>ol]:mt-1 [&_li::marker]:text-text-tertiary",
  "[&_a]:text-accent-600 [&_a]:underline [&_a]:underline-offset-2 [&_a:hover]:text-accent-500",
  "[&_code]:rounded-md [&_code]:bg-background-tertiary-default [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-body-2-regular",
  "[&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:bg-background-tertiary-default [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
  "[&_blockquote]:border-s-2 [&_blockquote]:border-separator-border [&_blockquote]:ps-3 [&_blockquote]:text-text-secondary",
  "[&_hr]:border-separator-border",
  "[&_table]:w-full [&_table]:border-collapse [&_th]:border-b [&_th]:border-border-table [&_th]:py-1 [&_th]:pe-3 [&_th]:text-start [&_th]:text-body-2-medium [&_td]:border-b [&_td]:border-border-table [&_td]:py-1 [&_td]:pe-3 [&_td]:text-body-2-regular",
  "[&_strong]:font-semibold",
);

export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cx(styles, className)}>
      <Markdown_ remarkPlugins={[remarkGfm]} components={{ a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" /> }}>{children}</Markdown_>
    </div>
  );
}
