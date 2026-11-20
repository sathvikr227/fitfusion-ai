// Minimal Markdown for AI replies: headings, bullet and numbered lists, bold,
// italic and inline code. Builds React nodes (no innerHTML), so model output
// can never inject markup. LLM answers arrived as raw "**Breakfast:**" text.

import React from "react"

function inline(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\s][^*]*\*)/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const token = m[0]
    const key = `${keyBase}-${i++}`
    if (token.startsWith("**") || token.startsWith("__")) out.push(<strong key={key} className="font-semibold">{token.slice(2, -2)}</strong>)
    else if (token.startsWith("`")) out.push(<code key={key} className="rounded bg-slate-100 px-1 py-0.5 text-[0.85em] dark:bg-slate-800">{token.slice(1, -1)}</code>)
    else out.push(<em key={key}>{token.slice(1, -1)}</em>)
    last = m.index + token.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

type Block =
  | { kind: "h"; level: number; text: string }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "p"; text: string }

function parse(source: string): Block[] {
  const blocks: Block[] = []
  let para: string[] = []
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", text: para.join(" ") })
    para = []
  }
  for (const raw of source.replace(/\r/g, "").split("\n")) {
    const line = raw.trim()
    if (!line) { flush(); continue }
    const h = line.match(/^(#{1,4})\s+(.*)$/)
    const ul = line.match(/^[-*•]\s+(.*)$/)
    const ol = line.match(/^\d+[.)]\s+(.*)$/)
    if (h) { flush(); blocks.push({ kind: "h", level: h[1].length, text: h[2] }); continue }
    if (ul || ol) {
      flush()
      const kind = ul ? "ul" : "ol"
      const text = (ul ?? ol)![1]
      const prev = blocks[blocks.length - 1]
      if (prev && prev.kind === kind) prev.items.push(text)
      else blocks.push({ kind, items: [text] })
      continue
    }
    para.push(line)
  }
  flush()
  return blocks
}

export default function Markdown({ text, className = "" }: { text: string; className?: string }) {
  const blocks = parse(String(text ?? ""))
  return (
    <div className={`space-y-2 break-words ${className}`}>
      {blocks.map((b, i) => {
        if (b.kind === "h") return <p key={i} className="pt-1 font-semibold">{inline(b.text, `h${i}`)}</p>
        if (b.kind === "p") return <p key={i}>{inline(b.text, `p${i}`)}</p>
        const List = b.kind === "ul" ? "ul" : "ol"
        return (
          <List key={i} className={`space-y-1 pl-5 ${b.kind === "ul" ? "list-disc" : "list-decimal"}`}>
            {b.items.map((it, j) => <li key={j}>{inline(it, `l${i}-${j}`)}</li>)}
          </List>
        )
      })}
    </div>
  )
}
