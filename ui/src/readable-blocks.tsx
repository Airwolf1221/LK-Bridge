/**
 * I1.4 (ADR 0103, part 11): page blocks as the owner reads them, never one run of text: headings as headings, paragraphs
 * as paragraphs, lists with their items, quotes with what they hold, and a cut as its block before and after (what goes
 * struck through). A block Markdown has no form for is named by its kind ("a table"), never left out.
 */
export type BlockView =
  | { readonly kind: 'heading'; readonly level: number; readonly text: string; readonly blockId?: string }
  | { readonly kind: 'paragraph'; readonly text: string; readonly blockId?: string }
  | {
      readonly kind: 'list';
      readonly ordered: boolean;
      readonly items: readonly { readonly blocks: readonly BlockView[] }[];
      readonly blockId?: string;
    }
  | { readonly kind: 'quote'; readonly blocks: readonly BlockView[]; readonly blockId?: string }
  | { readonly kind: 'other'; readonly label: string; readonly blockId?: string }
  | {
      readonly kind: 'cut';
      readonly blockId: string;
      readonly before: string;
      readonly removed: string;
      readonly after: string;
    };

function Block({ b }: { b: BlockView }) {
  switch (b.kind) {
    case 'heading': {
      const H = `h${Math.min(6, Math.max(3, b.level + 2))}` as 'h3' | 'h4' | 'h5' | 'h6';
      return <H className="readable-heading">{b.text}</H>;
    }
    case 'paragraph':
      return <p>{b.text}</p>;
    case 'list': {
      const items = b.items.map((it, n) => (
        <li key={n}>
          {it.blocks.map((x, k) => (
            <Block key={k} b={x} />
          ))}
        </li>
      ));
      return b.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
    }
    case 'quote':
      return (
        <blockquote>
          {b.blocks.map((x, k) => (
            <Block key={k} b={x} />
          ))}
        </blockquote>
      );
    case 'other':
      return <p className="muted">[{b.label}]</p>;
    case 'cut': {
      const at = b.before.indexOf(b.removed);
      return (
        <div className="readable-cut" data-cut={b.blockId}>
          <p>
            {at < 0 ? (
              <>
                {b.before} <del>{b.removed}</del>
              </>
            ) : (
              <>
                {b.before.slice(0, at)}
                <del>{b.removed}</del>
                {b.before.slice(at + b.removed.length)}
              </>
            )}
          </p>
          <p className="small-text muted">Leaves: {b.after || '(nothing: the block goes)'}</p>
        </div>
      );
    }
  }
}

/** Blocks, readable. */
export function ReadableBlocks({
  blocks,
  label,
}: {
  readonly blocks: readonly BlockView[];
  readonly label?: string;
}) {
  return (
    <div className="readable-blocks small-text" aria-label={label}>
      {blocks.map((b, n) => (
        <Block key={n} b={b} />
      ))}
    </div>
  );
}
