/**
 * T1 (ADR 0091): the Skill Tree Builder's API. Drafts belong to a project (the `project` query parameter, as every
 * scoped route); another project's ids are "not found". Nothing here calls LegendKeeper: publishing a tree is T3.
 *
 * - `GET /skill-trees`, `POST /skill-trees` (create), `GET /skill-trees/:id` (the draft and its check);
 * - `PUT /skill-trees/:id` the autosave: `{ baseRevision, draft }`, answered with the new revision and the check, or
 *   `409 REVISION_CONFLICT` when the tree changed since it was read;
 * - `POST /skill-trees/check` checks a draft without saving it (the import preview);
 * - `POST /skill-trees/:id/paths` the cheapest cost of a node from each root, on the stored draft;
 * - history: `GET …/history`, `GET …/history/:rev`, `POST …/checkpoint`, `POST …/restore` (confirmed);
 * - `GET …/export`, `POST /skill-trees/import` (new, or `into` an existing tree, confirmed),
 *   `POST /skill-trees/import/preview` (what an import would give, checked, saving nothing), `POST …/delete` (confirmed).
 */
import type { FastifyRequest } from 'fastify';
import * as z from 'zod';
import { AdminHttpError } from '../http.js';
import { checkDraft, pathsTo } from '../../skilltrees/check.js';
import { MAX_IMPORT_BYTES } from '../../skilltrees/exchange.js';
import { NODE_CATEGORIES, ROOT_TYPES, TREE_KINDS, CURRENCY_OF } from '../../skilltrees/model.js';
import { SkillTreeError } from '../../skilltrees/store.js';
import { confirmBody, idSchema, parseInput, projectParam, type Register } from './util.js';

const BODY_LIMIT = MAX_IMPORT_BYTES + 64 * 1024;

function run<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof SkillTreeError) throw new AdminHttpError(e.status, e.code, e.message, e.extra);
    throw e;
  }
}

export const registerSkillTrees: Register = (api, ctx) => {
  const projectOf = (req: FastifyRequest) =>
    ctx.project(parseInput(z.object({ project: projectParam }).loose(), req.query).project);
  const store = () => {
    const s = ctx.deps.runtime.skillTrees;
    if (!s)
      throw new AdminHttpError(503, 'SKILL_TREES_UNAVAILABLE', 'The Skill Tree Builder is not running.');
    return s;
  };
  const audit = (action: string, target: string, after?: Record<string, unknown>) =>
    ctx.deps.runtime.policy.store.audit('owner', `skilltree.${action}`, target, undefined, after);
  const params = z.object({ id: idSchema });

  api.get('/skill-trees', (req) => {
    const project = projectOf(req);
    return {
      project,
      trees: store().list(project.id),
      kinds: TREE_KINDS,
      currencyOf: CURRENCY_OF,
      categories: NODE_CATEGORIES,
      rootTypes: ROOT_TYPES,
    };
  });

  api.post('/skill-trees', (req, reply) => {
    const project = projectOf(req);
    const b = parseInput(
      z.object({
        graphId: z.string().trim().min(1).max(120),
        version: z.string().trim().min(1).max(120).optional(),
        title: z.string().max(200).optional(),
        kind: z.enum(TREE_KINDS),
      }),
      req.body,
    );
    const made = run(() => store().create(project.id, b, 'owner'));
    audit('create', made.id, { graphId: b.graphId, kind: b.kind });
    return reply.code(201).send(made);
  });

  api.get('/skill-trees/:id', (req) => {
    const project = projectOf(req);
    const got = run(() => store().get(project.id, parseInput(params, req.params).id));
    return { ...got, check: checkDraft(got.draft) };
  });

  api.put('/skill-trees/:id', { bodyLimit: BODY_LIMIT }, (req) => {
    const project = projectOf(req);
    const b = parseInput(z.object({ baseRevision: z.number().int().min(1), draft: z.unknown() }), req.body);
    return run(() =>
      store().save(project.id, parseInput(params, req.params).id, b.baseRevision, b.draft, 'owner'),
    );
  });

  api.post('/skill-trees/check', { bodyLimit: BODY_LIMIT }, (req) => {
    projectOf(req);
    const b = parseInput(z.object({ draft: z.unknown() }), req.body);
    return { check: checkDraft(run(() => store().parse(b.draft))) };
  });

  api.post('/skill-trees/:id/paths', (req) => {
    const project = projectOf(req);
    const b = parseInput(z.object({ node: z.string().min(1).max(120) }), req.body);
    const { draft } = run(() => store().get(project.id, parseInput(params, req.params).id));
    return { node: b.node, paths: pathsTo(draft, b.node) };
  });

  api.get('/skill-trees/:id/history', (req) => {
    const project = projectOf(req);
    return { history: run(() => store().history(project.id, parseInput(params, req.params).id)) };
  });

  api.get('/skill-trees/:id/history/:rev', (req) => {
    const project = projectOf(req);
    const p = parseInput(z.object({ id: idSchema, rev: z.coerce.number().int().min(1) }), req.params);
    const draft = run(() => store().revision(project.id, p.id, p.rev));
    return { draft, check: checkDraft(draft) };
  });

  api.post('/skill-trees/:id/checkpoint', (req) => {
    const project = projectOf(req);
    const b = parseInput(z.object({ note: z.string().max(500).default('') }), req.body);
    const id = parseInput(params, req.params).id;
    const entry = run(() => store().checkpoint(project.id, id, b.note, 'owner'));
    return { entry };
  });

  api.post('/skill-trees/:id/restore', (req) => {
    const project = projectOf(req);
    const b = parseInput(
      z.object({ revisionId: z.number().int().min(1), confirm: z.literal(true) }),
      req.body,
    );
    const id = parseInput(params, req.params).id;
    const done = run(() => store().restore(project.id, id, b.revisionId, 'owner'));
    audit('restore', id, { revisionId: b.revisionId });
    return done;
  });

  api.get('/skill-trees/:id/export', (req, reply) => {
    const project = projectOf(req);
    const id = parseInput(params, req.params).id;
    const doc = run(() => store().export(project.id, id));
    const name = `${doc.definition.graphId}-${doc.definition.version}.skill-tree.json`.replace(
      /[^A-Za-z0-9._-]/g,
      '_',
    );
    return reply.header('content-disposition', `attachment; filename="${name}"`).send(doc);
  });

  /** The file as sent: a JSON string (a file the dashboard read) or the document itself. */
  const documentOf = (document: unknown): unknown => {
    if (typeof document !== 'string') return document;
    try {
      return JSON.parse(document) as unknown;
    } catch {
      throw new AdminHttpError(400, 'INVALID_IMPORT', 'The file is not JSON.');
    }
  };

  // What an import would give, checked and saved nowhere: the preview before replacing a tree with a file.
  api.post('/skill-trees/import/preview', { bodyLimit: BODY_LIMIT }, (req) => {
    projectOf(req);
    const b = parseInput(z.object({ document: z.unknown() }), req.body);
    return run(() => store().preview(documentOf(b.document)));
  });

  api.post('/skill-trees/import', { bodyLimit: BODY_LIMIT }, (req, reply) => {
    const project = projectOf(req);
    const b = parseInput(
      z.object({ document: z.unknown(), into: idSchema.optional(), confirm: z.literal(true).optional() }),
      req.body,
    );
    if (b.into && b.confirm !== true)
      throw new AdminHttpError(
        400,
        'CONFIRM_REQUIRED',
        'Importing over a tree replaces its draft: confirm it.',
      );
    const done = run(() => store().import(project.id, documentOf(b.document), 'owner', b.into));
    audit('import', done.id, { into: b.into ?? null });
    return reply.code(b.into ? 200 : 201).send(done);
  });

  api.post('/skill-trees/:id/delete', (req) => {
    const project = projectOf(req);
    parseInput(confirmBody, req.body);
    const id = parseInput(params, req.params).id;
    run(() => store().delete(project.id, id));
    audit('delete', id);
    return { ok: true };
  });
};
