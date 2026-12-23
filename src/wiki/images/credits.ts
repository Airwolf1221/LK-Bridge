/**
 * FB-148 (the owner's decision of 22 December 2026): an image's credits say who made it, and a title never holds the
 * artist. Three undated text fields on the `image` type: `artist` (many: the name or handle as the artist gives it),
 * `source` (one: a public link to the work, or where it came from) and `credit_note` (one: “Commissioned”,
 * “recoloured from the original”). An artist is a person of our world, not of the setting's: never an entity, never
 * linked or offered by the names check.
 *
 * This module holds the rules, free of the store: what a title may not hold ({@link artistInTitle}), how a file's name
 * is sorted into a title and an artist ({@link sortFileTitle}), how an old `credit` is read ({@link splitCredit}),
 * which links are refused ({@link sourceProblem}) and the line shown under an image ({@link artLine}).
 */
import type { FieldDef } from '../types.js';

export const ARTIST_FIELD = 'artist';
export const SOURCE_FIELD = 'source';
export const CREDIT_NOTE_FIELD = 'credit_note';
export const CREDIT_FIELDS: readonly string[] = [ARTIST_FIELD, SOURCE_FIELD, CREDIT_NOTE_FIELD];

/** The value the Credits section's “Artist unknown” records (shown as “Artist unknown”, never “Art by Unknown”). */
export const ARTIST_UNKNOWN = 'Unknown';

/** The three fields as the image type holds them (a new wiki's type, and the start-up pass's `add_field`s). */
export const CREDIT_FIELD_DEFS: readonly FieldDef[] = [
  {
    key: ARTIST_FIELD,
    label: 'Artist',
    value: 'text',
    about:
      'Who made the image: the name or handle as the artist gives it (“Tam (pixiv12345678)”). A person of our world, not an entity; never in the title.',
  },
  {
    key: SOURCE_FIELD,
    label: 'Source',
    value: 'text',
    single: true,
    about:
      'A public link to the work, or where it came from. Never a link holding a sign-in, a token or a signature.',
  },
  {
    key: CREDIT_NOTE_FIELD,
    label: 'Credit note',
    value: 'text',
    single: true,
    about: 'A note on the credit: “Commissioned”, “recoloured from the original”, “AI-generated”.',
  },
];

/** A name compared with case, spacing, punctuation and accents set aside. */
export function normCredit(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Whether a recorded artist is the “Artist unknown” marker. */
export const isUnknownArtist = (a: string): boolean => normCredit(a) === normCredit(ARTIST_UNKNOWN);

/** A title's parts, as written between “ - ”. */
export function titleParts(title: string): string[] {
  return title.split(/\s+[-–—]\s+/u).map((p) => p.trim());
}

const joinParts = (parts: readonly string[]): string => parts.filter((p) => p.length > 0).join(' - ');

/** “drawn by …”, “art by …”, “illustrated by …”, “artist: …” (a bare “by” is never enough). */
const CREDIT_WORDS = /^(.*?)(?:^|\s|\()(?:drawn by|art by|illustrated by|artist\s*:)\s*(.+?)\)?$/iu;
/** A handle: “@lintree”, or a name with an account in brackets, “Tam (pixiv12345678)”. */
const AT_HANDLE = /(?:^|\s)@[\p{L}\p{N}_.]{2,}/u;
const BRACKET_HANDLE = /\(\s*[\p{L}_]*\d{6,}[\p{L}\p{N}_]*\s*\)/u;
/** A file's fingerprint: 32 hex digits anywhere, or the first eight in brackets at the end. */
const FULL_FINGERPRINT = /(?:^|[^0-9a-f])([0-9a-f]{32})(?![0-9a-f])/iu;
const SHORT_FINGERPRINT = /\(\s*((?=[0-9a-f]*\d)[0-9a-f]{8})\s*\)\s*$/iu;

export interface TitleRefusal {
  /** The part of the title that holds it, as written. */
  readonly part: string;
  /** The artist it names, when it names one (absent for a fingerprint). */
  readonly artist?: string;
  /** What it is: an artist's name, credit words, a handle, or a file's fingerprint. */
  readonly kind: 'artist' | 'credit_words' | 'handle' | 'fingerprint';
  /** The title with it taken out (“Move it to the credits”). */
  readonly title: string;
  /** The refusal in words: what it is and what to do. */
  readonly message: string;
}

export interface TitleContext {
  /** Artists recorded on this image, or given in the same call. */
  readonly own?: readonly string[];
  /** Artists recorded on any image of the wiki. */
  readonly wiki?: readonly string[];
  /** Names (and aliases) of what the image depicts: a part that is one of them is a name, not an artist. */
  readonly depicted?: readonly string[];
}

const artistWords = (artist: string): string =>
  `“${artist}” is the artist. Leave it out of the title and give artist: "${artist}".`;

/**
 * Whether a title holds the artist, compared part by part between “ - ”. Refused when a part is an artist recorded on
 * this image (or given in the same call); an artist recorded on any image, unless that part also names something the
 * image depicts; credit words (“drawn by …”); a handle; or a file's fingerprint. Null when the title is fine.
 */
export function artistInTitle(title: string, ctx: TitleContext = {}): TitleRefusal | null {
  const parts = titleParts(title);
  const own = new Map((ctx.own ?? []).filter((a) => !isUnknownArtist(a)).map((a) => [normCredit(a), a]));
  const wiki = new Map((ctx.wiki ?? []).filter((a) => !isUnknownArtist(a)).map((a) => [normCredit(a), a]));
  const depicted = new Set((ctx.depicted ?? []).map(normCredit));
  const without = (i: number, keep = '') => joinParts(parts.map((p, j) => (j === i ? keep : p)));
  // The fingerprint first: “… - lintree (d0a5be41)” is a file's name whether or not the artist is known.
  const full = FULL_FINGERPRINT.exec(title);
  if (full) {
    const hex = full[1]!;
    const left = joinParts(titleParts(title.replace(hex, ' ').replace(/\s+/g, ' ').trim()));
    return {
      part: hex,
      kind: 'fingerprint',
      title: left,
      message: `“${hex}” is the original file’s fingerprint, not a title. Leave it out of the title (the file’s name stays an alias, and finds the original again).`,
    };
  }
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const n = normCredit(part);
    if (!n) continue;
    const ownHit = own.get(n) ?? own.get(normCredit(part.replace(SHORT_FINGERPRINT, '')));
    if (ownHit)
      return { part, artist: ownHit, kind: 'artist', title: without(i), message: artistWords(ownHit) };
    const wikiHit = wiki.get(n);
    if (wikiHit && !depicted.has(n))
      return { part, artist: wikiHit, kind: 'artist', title: without(i), message: artistWords(wikiHit) };
    const words = CREDIT_WORDS.exec(part);
    if (words) {
      const artist = words[2]!.replace(SHORT_FINGERPRINT, '').trim();
      return {
        part,
        artist,
        kind: 'credit_words',
        title: without(i, words[1]!.trim()),
        message: artistWords(artist),
      };
    }
    if (AT_HANDLE.test(part) || BRACKET_HANDLE.test(part))
      return { part, artist: part, kind: 'handle', title: without(i), message: artistWords(part) };
  }
  const short = SHORT_FINGERPRINT.exec(title);
  if (short)
    return {
      part: short[1]!,
      kind: 'fingerprint',
      title: joinParts(titleParts(title.slice(0, short.index).trim())),
      message: `“${short[1]}” is the start of the original file’s fingerprint, not a title. Leave it out of the title (the file’s name stays an alias, and finds the original again).`,
    };
  return null;
}

/** “drawn by <artist> <32 hex>” at the end of a title or an alias (a file's name, as the import titled it). */
const DRAWN_BY_FILE = /^(.*?)\s*\bdrawn\s+by\s+(.+?)\s+([0-9a-f]{32})(?:\s.*)?$/iu;

/** The artist and fingerprint a file's name gives (“… drawn by lintree d0a5be41…”), and what is left before them. */
export function drawnByOf(text: string): { before: string; artist: string; fingerprint: string } | null {
  const m = DRAWN_BY_FILE.exec(text.trim());
  if (!m) return null;
  const artist = m[2]!.trim();
  if (!normCredit(artist)) return null;
  return { before: m[1]!.trim(), artist, fingerprint: m[3]!.toLowerCase() };
}

const capital = (s: string): string => (s ? s.charAt(0).toLocaleUpperCase('en-GB') + s.slice(1) : s);

/**
 * FB-148: a file's name is sorted out, never refused. “drawn by <artist> <32 hex>” becomes the artist and the title is
 * what is left; whatever else a title may not hold (a fingerprint, a handle, the artist given) is taken off. The
 * artist given in the call wins over the file name's. Returns the title, the artist the file named (if any), and
 * whether anything was taken off.
 */
export function sortFileTitle(
  title: string,
  ctx: TitleContext = {},
): { title: string; artist: string | null; changed: boolean } {
  let out = title.trim();
  let artist: string | null = null;
  const d = drawnByOf(out);
  if (d) {
    artist = d.artist;
    out = d.before.replace(/[\s,;:_-]+$/u, '');
  }
  const own = [...(ctx.own ?? []), ...(artist ? [artist] : [])];
  for (let i = 0; i < 8; i++) {
    const r = artistInTitle(out, { ...ctx, own });
    if (!r) break;
    out = r.title;
  }
  out = capital(out.trim()) || 'Image';
  return { title: out, artist, changed: out !== title.trim() };
}

/** Sentence punctuation or credit words: a credit that is more than a name or handle. */
const MORE_THAN_A_NAME =
  /[.!?;:]\s|https?:\/\/|\b(?:commission(?:ed)?|recolou?red|edited|from|via|after|ai[- ]generated)\b/iu;

/**
 * W5a.3's `credit` read as FB-148's credits: a name or handle (“Tam (pixiv12345678)”, “@lintree”, “Orrin”) is the
 * artist; anything more (“Commissioned from Orrin”) is the credit note.
 */
export function splitCredit(credit: string): { artist?: string; creditNote?: string } {
  const c = credit.trim().replace(/\s+/g, ' ');
  if (!c) return {};
  const words = c.split(' ').length;
  if (c.length <= 80 && words <= 5 && !MORE_THAN_A_NAME.test(c) && !/\bby\b/iu.test(c)) return { artist: c };
  return { creditNote: c.slice(0, 500) };
}

/** Query keys a sign-in, token or signature travels in. */
const SECRET_KEYS =
  /^(?:token|access_token|id_token|refresh_token|auth|authorization|key|api_?key|apikey|sig|signature|x-amz-.+|x-goog-.+|se|sp|sv|sr|st|skoid|sktid|expires|policy|key-pair-id|session|sessionid|sid|password|passwd|pass|pwd|code|jwt|secret|client_secret|hash|hmac|ticket)$/iu;

/**
 * Why a `source` cannot be kept, or null. A link (anything with a scheme) must be http or https, with no user or
 * password and no query key that carries a sign-in, a token or a signature. Plain words (“from the artist's shop”) are
 * fine.
 */
export function sourceProblem(source: string): string | null {
  const s = source.trim();
  if (!/^[a-z][a-z\d+.-]*:/iu.test(s) || /^[a-z]:\\/iu.test(s)) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return 'Not kept: that source reads as a link but is not one. Give the public address of the work, or say in words where it came from.';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:')
    return 'Not kept: a source link is a public web address (https). Give the public address of the work, or say in words where it came from.';
  const secret =
    u.username !== '' ||
    u.password !== '' ||
    [...u.searchParams.keys()].some((k) => SECRET_KEYS.test(k)) ||
    /(?:^|[&#])(?:access_token|id_token|token)=/iu.test(u.hash.slice(1));
  if (secret)
    return 'Not kept: that link holds a sign-in, a token or a signature. Give the public address of the work instead (without what follows “?” if that is where it is).';
  return null;
}

/** Whether a source is shown as a link: an https address, opened in a new tab with no referrer. */
export const sourceIsLink = (source: string): boolean => /^https:\/\/\S+$/iu.test(source.trim());

/** The muted line under an image: “Art by Tam (pixiv12345678)”, “Artist unknown”, or null when none is recorded. */
export function artLine(artists: readonly string[]): string | null {
  const known = artists.filter((a) => !isUnknownArtist(a));
  if (!known.length) return artists.length ? 'Artist unknown' : null;
  const list =
    known.length === 1 ? known[0]! : `${known.slice(0, -1).join(', ')} and ${known[known.length - 1]!}`;
  return `Art by ${list}`;
}

/** An image's credits as an import or a bulk change gives them. */
export interface Credits {
  readonly artists: readonly string[];
  readonly source: string | null;
  readonly creditNote: string | null;
}

export const NO_CREDITS: Credits = { artists: [], source: null, creditNote: null };

/**
 * The credits given: `artist` (one or several), `source`, `creditNote`, and W5a.3's `credit`, which still works: it
 * goes to the artist when it is only a name or handle and none was given, otherwise to the note when none was given.
 */
export function creditsOf(o: {
  artist?: string | readonly string[] | null | undefined;
  source?: string | null | undefined;
  creditNote?: string | null | undefined;
  credit?: string | null | undefined;
}): Credits {
  const given = (typeof o.artist === 'string' ? [o.artist] : (o.artist ?? []))
    .map((a) => a.trim().replace(/\s+/g, ' '))
    .filter((a) => a.length > 0);
  const artists = [...new Map(given.map((a) => [normCredit(a), a])).values()];
  let creditNote = o.creditNote?.trim() || null;
  if (o.credit?.trim()) {
    const c = splitCredit(o.credit);
    if (c.artist && !artists.length) artists.push(c.artist);
    else if (!creditNote) creditNote = c.creditNote ?? c.artist ?? null;
  }
  return { artists, source: o.source?.trim() || null, creditNote };
}

/** The operations giving a new image (a `$ref` or uid) its credits. */
export function creditOps(subject: string, c: Credits): Record<string, unknown>[] {
  return [
    ...c.artists.map((a) => ({ op: 'set_fact', subject, property: ARTIST_FIELD, value: { text: a } })),
    ...(c.source ? [{ op: 'set_fact', subject, property: SOURCE_FIELD, value: { text: c.source } }] : []),
    ...(c.creditNote
      ? [{ op: 'set_fact', subject, property: CREDIT_NOTE_FIELD, value: { text: c.creditNote } }]
      : []),
  ];
}
