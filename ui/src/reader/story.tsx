/**
 * W4b.1 (ADR 0120): a story in the reader: its map, its acts, and each chapter position in order with its plan and its
 * chapter, their numbers and datelines, and the plan's Question Gate. Read-only, like the rest of the reader.
 */
import { Badge, Empty, ErrorNote, Loading } from '../components';
import { WLink, useReadApi, useTabTitle } from './common';

interface StoryData {
  story: { uid: string; title: string; continuity: string; span?: string; status?: string };
  acts: { uid: string; act: number; title?: string; name: string; span?: string }[];
  chapters: {
    number: number;
    act?: number;
    title?: string;
    plan?: { uid: string; name: string; date?: string; gate: 'open' | 'closed' | 'none'; status?: string };
    chapter?: {
      uid: string;
      name: string;
      dateline?: string;
      status?: string;
      pov?: string;
      override?: string;
    };
  }[];
  hasActs: boolean;
}

function ChapterRows({ chapters }: { chapters: StoryData['chapters'] }) {
  if (!chapters.length) return <Empty>No chapter planned yet.</Empty>;
  return (
    <ol className="plain-list story-chapters">
      {chapters.map((c) => (
        <li key={c.number} data-testid={`chapter-${c.number}`}>
          <strong>
            Chapter {c.number}
            {c.title ? `: ${c.title}` : ''}
          </strong>
          {c.chapter ? (
            <>
              {' '}
              · <WLink href={`/w/doc/${c.chapter.uid}`}>the chapter</WLink>
              {c.chapter.dateline && <span className="muted small-text"> · {c.chapter.dateline}</span>}
              {c.chapter.status && <Badge>{c.chapter.status}</Badge>}
              {c.chapter.override && (
                <span className="muted small-text">
                  {' '}
                  · saved past the Drafting Gate: {c.chapter.override}
                </span>
              )}
            </>
          ) : (
            <span className="muted small-text"> · not written yet</span>
          )}
          {c.plan && (
            <div className="small-text">
              <WLink href={`/w/doc/${c.plan.uid}`}>the plan</WLink>
              {c.plan.date && <span className="muted"> · planned for {c.plan.date}</span>}
              {c.plan.gate !== 'none' && (
                <span className="muted">
                  {' '}
                  · Question Gate {c.plan.gate === 'open' ? 'open (questions to settle)' : 'closed'}
                </span>
              )}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

export function StoryView({ uid }: { uid: string }) {
  const r = useReadApi<StoryData>(`story?uid=${encodeURIComponent(uid)}`);
  useTabTitle(r.data ? r.data.story.title : undefined);
  if (r.error) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const { story, acts, chapters, hasActs } = r.data;
  return (
    <article>
      <p className="entity-type">
        <WLink href="/w/documents">Stories</WLink> · {story.continuity}
      </p>
      <h1>{story.title}</h1>
      <p className="muted small-text">
        {story.span ? `${story.span} · ` : ''}
        <WLink href={`/w/doc/${story.uid}`}>Story Map</WLink>
        {story.status ? ` · ${story.status}` : ''}. Fiction: never canon evidence.
      </p>
      {hasActs ? (
        acts.map((a) => (
          <section key={a.uid}>
            <h2>
              Act {a.act}
              {a.title ? `: ${a.title}` : ''}
            </h2>
            <p className="muted small-text">
              <WLink href={`/w/doc/${a.uid}`}>{a.name}</WLink>
              {a.span ? ` · ${a.span}` : ''}
            </p>
            <ChapterRows chapters={chapters.filter((c) => c.act === a.act)} />
          </section>
        ))
      ) : (
        <ChapterRows chapters={chapters} />
      )}
      {hasActs && chapters.some((c) => c.act === undefined) && (
        <section>
          <h2>Not in an act</h2>
          <ChapterRows chapters={chapters.filter((c) => c.act === undefined)} />
        </section>
      )}
    </article>
  );
}
