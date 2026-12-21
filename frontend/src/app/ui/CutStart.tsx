import "./ui.css";

/**
 * A text that is cut at its start when there is no room for it ("...tx_throughput_bps"): the end of a
 * field name tells the fields of one topic apart. For a flex child; the full text stays in the
 * document, the caller shows it in a title.
 */
export function CutStart(p: { children: string; className?: string }) {
  return (
    <span className={["rde-cut-start", p.className].filter(Boolean).join(" ")}>
      <bdi dir="ltr">{p.children}</bdi>
    </span>
  );
}
