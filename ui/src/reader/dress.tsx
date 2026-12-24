import { useState, useRef, useEffect } from 'react';
import { Empty, ErrorNote, Loading, RefreshError } from '../components';
import { useReaderParams, WLink } from './common';
import { Lightbox, type Tile } from './gallery';
import { useLiveApi } from './live';
import './dress.css';

type Link = { uid: string; href: string; name: string };
type Piece = Tile & { direct: boolean; wearers: (Link & { basis: string | null })[] };
type Group = { period: string; outfits: Link[]; images: Piece[] };

export default function DressTab({ uid }: { uid: string }) {
  const { asOf } = useReaderParams();
  const query = new URLSearchParams({ ref: uid });
  if (asOf) query.set('asOf', asOf);
  const r = useLiveApi<Group[]>('/wiki/gallery/dress?' + query.toString(), () => true);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  return (
    <>
      <RefreshError of={r} />
      <Wardrobe key={query.toString()} groups={r.data} />
    </>
  );
}

function Wardrobe({ groups }: { groups: Group[] }) {
  const { asOf } = useReaderParams();
  const [chosen, choose] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const approved = groups.filter((g) => g.images[0]?.authority === 'approved_reference');
  const selection = chosen.flatMap((id) => {
    const group = approved.find((g) => g.images.some((i) => i.uid === id));
    return group ? [{ group, image: group.images.find((i) => i.uid === id)! }] : [];
  });
  const comparison = useRef<HTMLElement>(null);
  useEffect(() => {
    if (selection.length === 2) comparison.current?.focus();
  }, [selection.length]);
  const all = groups.flatMap((g) => g.images);
  const authority = all.find((i) => i.uid === open)?.authority;
  const images = [
    ...new Map(all.filter((i) => i.authority === authority).map((i) => [i.uid, i] as const)).values(),
  ];
  const index = images.findIndex((i) => i.uid === open);
  function card(image: Piece, group: Group, comparing = false) {
    const selected = chosen.includes(image.uid);
    return (
      <figure key={image.uid}>
        {comparing && (
          <strong>
            {group.period} · {group.outfits.map((o) => o.name).join(' & ')}
          </strong>
        )}
        <button className="dress-art" aria-label={'Enlarge ' + image.name} onClick={() => setOpen(image.uid)}>
          <img loading="lazy" src={comparing ? image.large : image.thumb} alt={image.name} />
        </button>
        <figcaption>
          <WLink href={image.href + '/image'}>{image.name}</WLink>
          {image.direct && <div>Depicts this culture</div>}
          {image.wearers.map((w) => (
            <div key={w.uid}>
              {w.basis ? 'Worn by a member' : 'Worn by'} · <WLink href={w.href}>{w.name}</WLink>
              {w.basis && <div className="muted small-text">{w.basis}</div>}
            </div>
          ))}
          {image.authority === 'approved_reference' && (
            <button
              aria-pressed={selected}
              disabled={!selected && selection.length === 2}
              onClick={() =>
                choose(
                  selected
                    ? chosen.filter((id) => id !== image.uid)
                    : [...selection.map((s) => s.image.uid), image.uid],
                )
              }
            >
              {selected ? 'Remove from comparison' : 'Compare'}
            </button>
          )}
        </figcaption>
      </figure>
    );
  }
  function list(rows: Group[]) {
    return rows.map((g, n) => {
      const count = new Set(g.images.flatMap((i) => i.wearers.map((w) => w.uid))).size;
      return (
        <section key={n}>
          {rows[n - 1]?.period !== g.period && <h4>{g.period}</h4>}
          <div className="dress-label">
            {g.outfits.map((o) => (
              <WLink key={o.uid} href={o.href}>
                {o.name}
              </WLink>
            ))}
            <span className="muted">
              {count} {count === 1 ? 'wearer' : 'wearers'}
            </span>
          </div>
          <div className="dress-grid">{g.images.map((i) => card(i, g))}</div>
        </section>
      );
    });
  }
  const alternatives = groups.filter((g) => g.images[0]?.authority === 'alternative');
  const mood = groups.filter((g) => g.images[0]?.authority === 'mood');
  return (
    <div className="dress">
      <h3>Approved references</h3>
      <p className="muted">
        {asOf ? 'At the selected date, plus undated pieces.' : 'All periods, earliest first.'} Each picture
        shows one example of dress, without setting a rule for the culture.
      </p>
      {selection.length === 2 && (
        <section ref={comparison} tabIndex={-1} aria-label="Compare garments">
          <h3>Side by side</h3>
          <div className="dress-grid dress-pair">{selection.map((s) => card(s.image, s.group, true))}</div>
        </section>
      )}
      {selection.length === 1 && (
        <p role="status">Choose a second reference to compare with {selection[0]!.image.name}.</p>
      )}
      {selection.length !== 2 &&
        (approved.length ? list(approved) : <Empty>No approved outfit references to show.</Empty>)}
      {(alternatives.length > 0 || mood.length > 0) && (
        <details>
          <summary>Alternatives and mood pieces</summary>
          {!!alternatives.length && (
            <>
              <h3>Alternatives</h3>
              {list(alternatives)}
            </>
          )}
          {!!mood.length && (
            <>
              <h3>Mood pieces</h3>
              {list(mood)}
            </>
          )}
        </details>
      )}
      {index >= 0 && (
        <Lightbox
          images={images}
          index={index}
          onIndex={(n) => setOpen(images[n]!.uid)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
