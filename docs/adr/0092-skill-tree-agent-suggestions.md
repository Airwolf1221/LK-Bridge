# ADR 0092 — T2: agents draft the blank nodes, the owner approves

**Status: Superseded** by [ADR 0098](0098-system-mechanics-retired.md) (R1, 9 December 2026). The System mechanics were removed from the bridge; this record is history, and the code and documents it links to are at commit `d82e812`. The status it had before:

**Status** Accepted, 3 December 2026. It replaces the T2 plan in ADR 0091's "What T2 and T3 need" (agents writing
`content` and `status = 'drafted'` into the draft through its revision lock).

## Context

T1 (ADR 0091) lets the owner draw a skill tree and leave typed blanks: a node with a category, a region and an intent
note, but no content. T2 lets agents (Claude, ChatGPT, Gemini) fill those blanks. ADR 0091 assumed an agent would write
into the draft itself, through the same optimistic lock as the owner's autosave. That would have made every agent's
write a revision the owner's open builder did not have, so the owner's next autosave would be refused as a conflict
because an agent wrote; and an agent's content would be in the tree, in its history and in its digest, before the owner
had looked at it.

## Decisions

1. **An agent's submission is a suggestion beside the tree, never in it.** Migration `5620_skill_tree_suggestions.sql`
   adds `skill_tree_suggestions` (tree, node, kind `content` or `question`, status, the submitter's principal id and
   label, the node's category, the content, the rationale, the question, `revision`, `replaces`, the node's status when
   submitted, when and by whom it was decided, the owner's note, and whether the owner edited it before approving). A
   submission changes no draft row, no revision, no history entry and no digest; the owner's autosave is never refused
   because an agent wrote. The table is in the one database, so in every backup.

2. **Approval is the owner's ordinary builder change.** "Approve" copies the suggestion's content (or the owner's edit
   of it) into the node, with status `approved`, the agent as author (`content_author`, `content_at` the submission's
   time), `approvedBy: 'owner'` and the time, and the suggestion's id in the node's new `suggestion` annotation
   (`skill_tree_nodes.suggestion_id`). It is one change on the undo stack, saved by the autosave on the owner's revision;
   so undo, the history, export and the digest treat it as any other edit of the owner's. The `suggestion` annotation
   is in the export's annotations part and read back on import; it is not in the definition, so it never moves the
   digest.

3. **The suggestion's status follows the saved draft.** Each save compares which node referenced which suggestion
   before and after: a suggestion a node now references is `approved` (and `edited` when the content differs); one no
   longer referenced (an undo, a cleared node) is `open` again; one replaced by another suggestion on the same node is
   `superseded`, unless the save is an undo back to it, which reopens the other. A deleted node leaves its suggestions as
   they were. Rejection, an answer and reopening a rejected suggestion are recorded on the bridge directly (audited
   `skilltree.suggestion.reject`, `.answer`, `.reopen`): they do not change the tree.

4. **A node takes several suggestions, and questions.** Each is shown beside the current content with its rationale.
   The owner approves one, edits one and approves it, or rejects one with a note (required). Agents read rejection notes
   and answers in the node's context. A question is a suggestion of kind `question`, answered with a note. An agent may
   replace its own open suggestion (`replaces`). An approved node takes a suggestion only marked `revision: true`. Roots
   are the owner's.

5. **The engine validates before anything is stored.** A suggestion's content must have its category's shape (a stat
   node: stat effects only; an Ability: a grant and its `ability` contract, whose id matches the grant; an Improvement:
   an improvement target and a description; a Mastery: options and no effects; a Signature or System node: a
   description), and then the whole tree, with the node filled and approved, must still load under the tree's rule set:
   only problems that the filled node adds are refusals (a blank elsewhere, or an error already there, is not the
   agent's). A batch is all or nothing (at most 20 items); each refusal names its node, its code and the engine's rule
   (`integral flat required: …`). `SKILL_TREE_OPEN_SUGGESTIONS_MAX` (default 5,000, on the Settings page) bounds a
   tree's open items; past it a submission is refused (`TOO_MANY_OPEN`).

6. **Four MCP tools, on the bridge's database only.** `skill_tree_list`, `skill_tree_nodes` (filters and paging) and
   `skill_tree_node` (the node's whole context: format and rules for its category with D63 and D64, intent, region and
   its note, neighbours, elements within a few steps, the roots that reach it and their cheapest cost, approved notables
   nearby, the tree's description, earlier suggestions and questions) at scope `read`; `skill_tree_suggest` (content,
   a batch, or a question: the question tool merged into it) at scope `write`, which records the submitter from the
   connection's token. None calls LegendKeeper or spends budget. **No tool approves, at any scope**: approving is a
   dashboard action of the owner's only. A tree is named by its id, by `graphId@version`, or by a graphId held at one
   version only.

7. **The owner's context for agents.** A tree has a description and a region has a note, both annotations (export,
   import, history; not in the digest), both shown to agents in the node's context.

8. **The builder's review.** Nodes with open items are marked on the canvas (a question outranks a suggestion); the
   toolbar counts them; the side panel's Review tab lists them, filtered by region and agent, and shows the selected
   node's review (context, each suggestion beside the current content with the rationale, Approve, Edit and approve,
   Reject with a note; an answer box for a question; earlier decisions, with Reopen for a rejection). The Skill Trees
   list counts each tree's open items and lists them across the project, filtered by tree, region and agent, each
   linking to its node in the builder. The builder polls every 10 seconds; polling changes only the review list and the
   marks, never the draft or what the owner is typing.

9. **The bridge guide** gains "Skill trees": the workflow, the node format by category, D63, D64, that rule numbers
   are locked (a rule change is a decision proposed to the owner, never a node), that an ability's own contract
   belongs to the ability, and the canon to read first (the Skills System sources under AI REPOSITORY › Setting
   Framework › The System, and "Xiulian (Cultivation) - Magical Tradition" for Xiulian nodes).

## Consequences

- An agent's write can never conflict with the owner's, and nothing an agent writes is in a tree until the owner
  approves it.
- The `drafted` status stays for the owner's own unfinished content; agents' content goes from a suggestion straight to
  `approved` when the owner takes it.
- T3 (publishing) is unaffected: it publishes the draft, in which only approved content stands.

## Open

- Agents cannot be notified when the owner decides; they read decisions with `skill_tree_node` or the
  `hasRejections` filter.
- A suggestion stays tied to its node id; a node renamed by the owner orphans its suggestions (they are listed no more).
