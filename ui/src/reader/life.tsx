/**
 * FB-147 (the owner's decision of 22 December 2026): a person's Life tab, their life told in chapters, one for each
 * name they bore (src/wiki/life-tab.ts). A page to read, not a form: one column, generous spacing, no uids, statuses or
 * truth badges unless something is in doubt. Its own chunk, loaded when the tab is opened; it opens at the chapter
 * holding the reader's date, and a link followed and Back return to the same place.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Empty, ErrorNote, Loading, RefreshError } from '../components';
import type {
  LifeChapter,
  LifeIcon,
  LifeLine,
  LifeStory,
  LifeTab as LifeData,
} from '../../../src/wiki/life-tab';
import { WLink, Truth, type EntityPageData } from './common';
import { useCachedRead } from './cache';
import { headerBottom } from './contents';
import { EditContext, EditableFact, useEdit } from './editable';
import type { Saved } from './facts';
import { affectsPage, includes, useLiveView } from './live';
import { usePanelReady } from './panel';
import './life.css';

const ICONS: Record<LifeIcon, { glyph: string; label: string }> = {
  office: { glyph: '♔', label: 'Office' },
  title: { glyph: '✦', label: 'Title' },
  member: { glyph: '◆', label: 'Membership' },
  allegiance: { glyph: '⚑', label: 'Allegiance' },
  home: { glyph: '⌂', label: 'Home' },
  culture: { glyph: '❖', label: 'Culture' },
  life: { glyph: '✧', label: 'State of life' },
  divine: { glyph: '☉', label: 'Divinity' },
  person: { glyph: '⚭', label: 'People' },
};
/** An open point's words are cut to about this many characters, the rest behind "more". */
const POINT_WORDS = 120;
/** Where the tab was read, kept on the history entry so Back returns to it. */
const PLACE = 'lifePlace';

function cut(text: string): string {
  if (text.length <= POINT_WORDS) return text;
  return text.slice(0, POINT_WORDS).replace(/\s+\S*$/u, '') + '…';
}

/** Every uid the tab names (the people, places and offices it links to, and its events), for live updates. */
function named(data: LifeData | undefined): string[] {
  if (!data) return [];
  const out = new Set<string>();
  for (const l of data.lives)
    for (const c of l.chapters) {
      for (const p of c.parts)
        for (const x of p.lines) {
          if (x.link) out.add(x.link.uid);
          for (const e of x.events) out.add(e.uid);
        }
      for (const e of c.events) out.add(e.uid);
    }
  return [...out];
}

export default function LifeTab({ page }: { page: EntityPageData }) {
  const uid = page.uid;
  const r = useCachedRead<LifeData>(`life?ref=${uid}`);
  const outer = useEdit();
  const reload = r.reload;
  const edit = useMemo(
    () => ({
      writable: outer.writable,
      saved: (s: Saved | null) => {
        if (s) reload();
        outer.saved(s);
      },
    }),
    [outer, reload],
  );
  const others = named(r.data);
  useLiveView('life:' + uid, {
    match: (s) => affectsPage(page, s) || others.some((o) => includes(s.pages, o)),
    refresh: r.backgroundReload,
    blocked: () => !!document.querySelector('.fact-editor'),
  });
  usePanelReady(r.data !== undefined || r.error !== undefined);
  const root = useRef<HTMLDivElement>(null);
  const placed = useRef<string | null>(null);
  // It opens at the chapter holding the reader's date; Back after a link returns to where it was read.
  useLayoutEffect(() => {
    const el = root.current;
    if (!r.data || !el) return;
    const key = `${uid}|${r.data.date.text}`;
    if (placed.current === key) return;
    placed.current = key;
    const kept = (history.state as Record<string, unknown> | null)?.[PLACE] as
      { key: string; y: number } | undefined;
    if (kept?.key === key) {
      window.scrollTo?.(0, kept.y);
      return;
    }
    const now = el.querySelector<HTMLElement>('[data-now]');
    if (now && typeof now.getBoundingClientRect === 'function') {
      const top = now.getBoundingClientRect().top + window.scrollY - headerBottom() - 12;
      if (now.getBoundingClientRect().top > window.innerHeight * 0.6 || top < window.scrollY)
        window.scrollTo?.(0, Math.max(0, top));
    }
  }, [r.data, uid]);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const data = r.data;
  if (!data.lives.some((l) => l.chapters.length)) return <Empty>Nothing in this life is dated yet.</Empty>;
  const keep = () => {
    history.replaceState(
      {
        ...(history.state as object | null),
        [PLACE]: { key: `${uid}|${data.date.text}`, y: window.scrollY },
      },
      '',
    );
  };
  return (
    <EditContext.Provider value={edit}>
      <div
        className="life-tab"
        data-testid="life-tab"
        ref={root}
        onClickCapture={(e) => {
          if ((e.target as HTMLElement).closest('a[href]')) keep();
        }}
      >
        <RefreshError of={r} />
        {data.lives.map((l) =>
          data.lives.length > 1 ? (
            <details key={l.uid} className="life-story" open={l.open}>
              <summary>
                <h2 className="life-heading">{l.heading}</h2>
                <span className="life-span muted">
                  {l.name}
                  {lifeSpan(l) ? `, ${lifeSpan(l)}` : ''}
                </span>
              </summary>
              <Life life={l} />
            </details>
          ) : (
            <Life key={l.uid} life={l} />
          ),
        )}
      </div>
    </EditContext.Provider>
  );
}

function lifeSpan(l: LifeStory): string {
  if (l.born && l.died) return `${l.born} to ${l.died}`;
  if (l.born) return `born ${l.born}`;
  if (l.died) return `died ${l.died}`;
  return '';
}

function Life({ life }: { life: LifeStory }) {
  return (
    <div className="life-chapters">
      {life.chapters.map((c, i) => (
        <Chapter key={`${c.fact ?? 'life'}-${i}`} chapter={c} />
      ))}
      {life.alsoKnownAs.length > 0 && (
        <p className="life-aka muted">
          Also known as{' '}
          {life.alsoKnownAs.map((a, i) => (
            <span key={a.fact}>
              {i > 0 && ', '}
              <EditableFact fact={a.fact} label={`the name ${a.name}`}>
                {a.name}
              </EditableFact>
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

function Chapter({ chapter: c }: { chapter: LifeChapter }) {
  const [more, setMore] = useState(false);
  const divided = c.parts.length > 1 || c.parts.some((p) => p.age || p.century);
  let lastAge: string | null = null;
  return (
    <section className="life-chapter" aria-label={c.name} {...(c.now ? { 'data-now': '' } : {})}>
      <header className="life-chapter-head">
        {c.portrait && (
          <WLink href={c.portrait.href} className="life-portrait">
            <img src={c.portrait.src} alt={c.portrait.name} loading="lazy" />
          </WLink>
        )}
        <div>
          {c.now && <p className="life-now">{c.now}</p>}
          <h3>
            {c.fact ? (
              <EditableFact fact={c.fact} label={`the name ${c.name}`}>
                {c.name}
              </EditableFact>
            ) : (
              c.name
            )}
          </h3>
          <p className="life-dates muted">{c.dates}</p>
        </div>
      </header>
      {c.still.length > 0 && (
        <p className="life-still">
          Still{' '}
          {c.still.map((s, i) => (
            <span key={s.fact}>
              {i > 0 && (i === c.still.length - 1 ? ' and ' : ', ')}
              {s.href ? <WLink href={s.href}>{s.name}</WLink> : s.name}
            </span>
          ))}
        </p>
      )}
      {c.parts.map((p, i) => {
        const age = p.age !== lastAge && p.age ? p.age : null;
        lastAge = p.age;
        return (
          <div key={i} className="life-part">
            {divided && age && <h4>{age}</h4>}
            {divided && p.century && <h5>{p.century}</h5>}
            {p.lines.length > 0 && (
              <ul className="life-lines">
                {p.lines.map((x, j) => (
                  <Line key={`${x.facts.join()}-${j}`} line={x} />
                ))}
              </ul>
            )}
          </div>
        );
      })}
      {c.unknowns.length > 0 && (
        <ul className="life-lines life-unknowns">
          {c.unknowns.map((u) => (
            <Unknown key={u.point} text={u.text} />
          ))}
        </ul>
      )}
      {c.events.length > 0 &&
        (more ? (
          <ul className="life-lines life-more" aria-label="More events">
            {c.events.map((e) => (
              <li key={e.uid}>
                <span className="life-icon" aria-hidden="true" />
                <span className="life-words">
                  <WLink href={e.href}>{e.name}</WLink>
                </span>
                {e.date && <span className="life-when muted">{e.date}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="life-foot">
            <button type="button" className="link-button" aria-expanded={false} onClick={() => setMore(true)}>
              and {c.events.length} more event{c.events.length === 1 ? '' : 's'}
            </button>
          </p>
        ))}
    </section>
  );
}

function Line({ line: x }: { line: LifeLine }) {
  const icon = ICONS[x.icon];
  const words = x.link ? <WordsWithLink words={x.words} link={x.link} /> : x.words;
  return (
    <li>
      <span className="life-icon" title={icon.label} aria-hidden="true">
        {icon.glyph}
      </span>
      <span className="life-words">
        <EditableFact fact={x.facts[0]} label={x.words}>
          {words}
        </EditableFact>
        {x.events.map((e) => (
          <span key={e.uid} className="life-event">
            {' · '}
            <WLink href={e.href}>{e.name}</WLink>
          </span>
        ))}
        {x.doubt && (
          <>
            {' '}
            <Truth truth={x.doubt.truth} {...(x.doubt.reason ? { reason: x.doubt.reason } : {})} quiet />
          </>
        )}
      </span>
      <span className="life-when muted">{x.date}</span>
    </li>
  );
}

/** The line's words, with the entity it names as a link where its name appears in them. */
function WordsWithLink({ words, link }: { words: string; link: NonNullable<LifeLine['link']> }) {
  const at = words.indexOf(link.name);
  if (at < 0)
    return (
      <>
        {words} (<WLink href={link.href}>{link.name}</WLink>)
      </>
    );
  return (
    <>
      {words.slice(0, at)}
      <WLink href={link.href}>{link.name}</WLink>
      {words.slice(at + link.name.length)}
    </>
  );
}

function Unknown({ text }: { text: string }) {
  const [whole, setWhole] = useState(false);
  const short = cut(text);
  return (
    <li className="muted">
      <span className="life-icon" aria-hidden="true">
        ?
      </span>
      <span className="life-words">
        {whole ? text : short}
        {short !== text && !whole && (
          <>
            {' '}
            <button type="button" className="link-button" onClick={() => setWhole(true)}>
              more
            </button>
          </>
        )}
      </span>
    </li>
  );
}
