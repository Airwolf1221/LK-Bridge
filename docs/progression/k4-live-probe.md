# K4 live probe on a new Arkona Working fixture

Use the owner's write-scope connection after deploy. Record the deployed commit and the initial System Statistics group-write setting. The Working proposal specifies the mechanical fields and leaves the layout open. This probe uses explicit synthetic labels and styles.

## Create the page

Browse Arkona's Working navigation. Use the returned root node's `node.id` for `<WORKING_ID>`. Stop before creation if the lookup fails or is ambiguous. Choose a fresh fixture name if it already exists.

```text
browse_repository_tree {"project":"Arkona","path":"[NAV] Working","depth":1}
```

Pass that ID as the parent. Wait for the create job to succeed and substitute its new page ID for `<PAGE>`. Read the page back directly.

```text
create_many_resources {"project":"Arkona","items":[{"key":"fixture","parent":"<WORKING_ID>","name":"[BWRK] K4 S1 Skills Fixture","status":"working","tags":["Working"]}]}
lk_api_read {"project":"Arkona","operationId":"getResource","params":{"path":{"resourceId":"<PAGE>"}},"detail":"full"}
```

**Stop the probe if the returned `parentId` is missing or differs from `<WORKING_ID>`.** Check this before creating documents, seeding properties or committing any event. Confirm the project, BWRK name, Working tag and exactly one `Status` row with the value `Working` in `PROPERTIES`. Take `<MAIN>` from the new page’s Main document. Wait for each queued job to succeed before its next dependent call.

The new bare page has no registered template. Create the following documents. Expect an empty versioned ledger in the default JSON code format.

```text
create_document {"project":"Arkona","page":"<PAGE>","name":"System Ledger","type":"page"}
create_document {"project":"Arkona","page":"<PAGE>","name":"Skill Investments","type":"page"}
create_document {"project":"Arkona","page":"<PAGE>","name":"History & Resets","type":"page"}
create_document {"project":"Arkona","page":"<PAGE>","name":"Hidden","type":"page"}
read_system_ledger {"project":"Arkona","resource":"<PAGE>"}
```

## Seed the fixture

Add the remaining metadata rows to the existing `PROPERTIES` group with `set_facts`. Skip any other group already present and confirm its values. The three Probe rows supply formatted content for the S2 group-write check.

```text
set_facts {"project":"Arkona","page":"<PAGE>","property":"PROPERTIES","facts":{"Subject":"K4 S1 Skills Fixture","Scope":"Synthetic Working acceptance fixture","Continuity Type":"","Continuity":"","Inheritance":"","Temporal Scope":"","Reference Type":""},"lastMajorRevision":"skip"}
lk_api_write {"project":"Arkona","operationId":"createProperty","params":{"path":{"resourceId":"<PAGE>"},"body":{"kind":"resourceCollection","title":"Dependencies","items":[]}}}
lk_api_write {"project":"Arkona","operationId":"createProperty","params":{"path":{"resourceId":"<PAGE>"},"body":{"kind":"resourceCollection","title":"Related Sources","items":[]}}}
lk_api_write {"project":"Arkona","operationId":"createProperty","params":{"path":{"resourceId":"<PAGE>"},"body":{"kind":"keyValue","title":"System Statistics","rows":[{"key":"STR","text":"pending"},{"key":"AGI","text":"pending"},{"key":"END","text":"pending"},{"key":"INT","text":"pending"},{"key":"MND","text":"pending"},{"key":"Level","text":"pending"},{"key":"Progress","text":"pending"},{"key":"Cap","text":"pending"},{"key":"Regime","text":"pending"},{"key":"Ordinary","text":"pending"},{"key":"Racial","text":"pending"},{"key":"Ascendant","text":"pending"},{"key":"Divine","text":"pending"},{"key":"Projection","text":"pending"},{"key":"Probe A","content":[{"text":"8","bold":true},{"text":" (fixture)","italic":true}]},{"key":"Probe B","content":[{"text":"9","bold":true},{"text":" (fixture)","italic":true}]},{"key":"Probe note","content":[{"text":"Preserve these runs","bold":true},{"text":" (fixture)","italic":true}]}]}}}
lk_api_write {"project":"Arkona","operationId":"createProperty","params":{"path":{"resourceId":"<PAGE>"},"body":{"kind":"meter","title":"System Pools","mode":"bar","showIcon":true,"showMax":true,"items":[{"id":"k4poolhp","name":"HP","icon":"heart","color":"#AA3344","current":1,"max":1},{"id":"k4poolap","name":"AP","icon":"bolt","color":"#3344AA","current":1,"max":1},{"id":"k4poolst","name":"STA","icon":"star","color":"#33AA66","current":1,"max":1}]}}}
lk_api_write {"project":"Arkona","operationId":"createProperty","params":{"path":{"resourceId":"<PAGE>"},"body":{"kind":"resourceCollection","title":"Abilities","items":[]}}}
lk_api_write {"project":"Arkona","operationId":"createProperty","params":{"path":{"resourceId":"<PAGE>"},"body":{"kind":"resourceCollection","title":"Improvements","items":[]}}}
lk_api_write {"project":"Arkona","operationId":"createProperty","params":{"path":{"resourceId":"<PAGE>"},"body":{"kind":"resourceCollection","title":"Signatures","items":[]}}}
lk_api_write {"project":"Arkona","operationId":"createProperty","params":{"path":{"resourceId":"<PAGE>"},"body":{"kind":"resourceCollection","title":"System Nodes","items":[]}}}
lk_api_write {"project":"Arkona","operationId":"insertBlock","params":{"path":{"resourceId":"<PAGE>","documentId":"<MAIN>"},"body":{"block":{"kind":"infobox","layout":"wrapRight","rows":[{"kind":"keyValue","title":"Skills","rows":[{"key":"Level","text":"pending"},{"key":"Progress","text":"pending"},{"key":"Regime","text":"pending"},{"key":"Cap","text":"pending"},{"key":"HP","text":"pending"},{"key":"AP","text":"pending"},{"key":"STA","text":"pending"}]}]}}}}
get_resource {"project":"Arkona","resource":"<PAGE>"}
progression_read {"project":"Arkona","page":"<PAGE>","view":"author"}
```

Expect an empty engine head, thirteen managed statistics rows plus Projection, four empty Skills collections and AP at position 1. Record the AP item, display flags, Stats property ID `<STATS>` and the raw Probe note runs. The bridge supplies If-Match for versioned writes and checks sidebar property hashes.

## Resume an existing fixture

If the 1 December Gate 2 run stopped on the missing Status, use its existing page `cb5in18ayl2juk3dsmns83by` for `<PAGE>`. Read it with `getResource` as above and confirm its parent is the current `[NAV] Working` index (`yzeixr6c` in that run), its name starts with `[BWRK] ` and it carries the Working tag.

```text
set_facts {"project":"Arkona","page":"<PAGE>","facts":{"Status":"Working"}}
lk_api_read {"project":"Arkona","operationId":"listProperties","params":{"path":{"resourceId":"<PAGE>"}},"detail":"full"}
```

Wait for the repair job to succeed and verify exactly one `Status` row in `PROPERTIES` with the value `Working`. If setup was interrupted, create only the missing documents or properties from the steps above. Confirm the ledger is still empty, then continue from the S1-1 `progression_plan` below.

### Resume after a commit was interrupted

For the 2 December Gate 2 run, use page `k3as3pnh8u5krg3brvby18ft` as `<PAGE>`. Confirm its Working location, name, tag and Status as above. The S1-1 ledger append was verified and the queued System Statistics job later succeeded. Reconcile the rest of the projection.

```text
progression_reconcile {"project":"Arkona","page":"<PAGE>"}
progression_read {"project":"Arkona","page":"<PAGE>","view":"author"}
```

The bridge waits for queued native jobs it recorded, up to `PROGRESSION_NATIVE_JOB_WAIT_SECONDS` per job (120 seconds by default). If it returns `projection_pending` or `append_pending`, record `pendingJobs` and call `progression_reconcile` again to follow the existing jobs. Resume from the next sequence once reconcile reports `verified` and the author read has no differences. For the 2 December fixture that means planning S1-2, then S1-3.

## Plan and commit S1

Review each full diff and use its own plan token. For a stored result, follow its handle with `bridge_result_page` and successive offsets until `nextOffset` is null. Check that each commit reports `verified` at the expected sequence before continuing.

```text
progression_plan {"project":"Arkona","page":"<PAGE>","source":{"kind":"fixture","scenario":"S1","seq":"1"}}
progression_commit {"project":"Arkona","page":"<PAGE>","source":{"kind":"fixture","scenario":"S1","seq":"1"},"planToken":"<PLAN_TOKEN_1>"}
progression_plan {"project":"Arkona","page":"<PAGE>","source":{"kind":"fixture","scenario":"S1","seq":"2"}}
progression_commit {"project":"Arkona","page":"<PAGE>","source":{"kind":"fixture","scenario":"S1","seq":"2"},"planToken":"<PLAN_TOKEN_2>"}
progression_plan {"project":"Arkona","page":"<PAGE>","source":{"kind":"fixture","scenario":"S1","seq":"3"}}
progression_commit {"project":"Arkona","page":"<PAGE>","source":{"kind":"fixture","scenario":"S1","seq":"3"},"planToken":"<PLAN_TOKEN_3>"}
```

| Event | Level and progress | Cap | Unspent ordinary / racial / Ascendant / Divine | HP      | AP meter | STA     |
| ----- | ------------------ | --- | ---------------------------------------------- | ------- | -------- | ------- |
| S1-1  | 1 and 0/1          | 100 | 3 / 1 / 0 / 0                                  | 750/750 | absent   | 300/300 |
| S1-2  | 10 and 0/1         | 100 | 12 / 2 / 0 / 0                                 | 750/750 | absent   | 300/300 |
| S1-3  | 10 and 0/1         | 250 | 12 / 2 / 0 / 0                                 | 750/750 | 150/150  | 300/300 |

All five attributes are 25. Regime is mortal. At S1-3 compare AP's ID, position, icon and colour with the initial item. Expect three single-block ledger events with consecutive sequences and intact parent hashes. Projection reads `in sync at 3`.

```text
progression_read {"project":"Arkona","page":"<PAGE>","view":"author"}
progression_read {"project":"Arkona","page":"<PAGE>","view":"holder"}
read_system_ledger {"project":"Arkona","resource":"<PAGE>"}
get_resource {"project":"Arkona","resource":"<PAGE>"}
progression_reconcile {"project":"Arkona","page":"<PAGE>"}
progression_commit {"project":"Arkona","page":"<PAGE>","source":{"kind":"fixture","scenario":"S1","seq":"3"},"planToken":"<PLAN_TOKEN_3>"}
read_system_ledger {"project":"Arkona","resource":"<PAGE>"}
```

The author read has empty differences. The holder read includes only the public fields. Forced reconcile and exact replay return verified at 3 with zero LK writes. Compare the event IDs and account balances.

## Verify the S2 whole-group write

Enable **Write System Statistics as a group** on the dashboard for this check. Use the current propertyVersion from the first full read for `<HASH>`. Dry run and write use the same hash. Wait for verification and record the job ID.

```text
lk_api_read {"project":"Arkona","operationId":"getProperty","params":{"path":{"resourceId":"<PAGE>","propertyId":"<STATS>"}},"detail":"full"}
set_facts {"project":"Arkona","page":"<PAGE>","property":"System Statistics","propertyVersions":{"<STATS>":"<HASH>"},"facts":{"Probe A":"12","Probe B":"13"},"lastMajorRevision":"skip","dryRun":true}
set_facts {"project":"Arkona","page":"<PAGE>","property":"System Statistics","propertyVersions":{"<STATS>":"<HASH>"},"facts":{"Probe A":"12","Probe B":"13"},"lastMajorRevision":"skip"}
lk_api_read {"project":"Arkona","operationId":"getProperty","params":{"path":{"resourceId":"<PAGE>","propertyId":"<STATS>"}},"detail":"full"}
bridge_journal_lookup {"project":"Arkona","jobId":"<GROUP_JOB_ID>"}
progression_reconcile {"project":"Arkona","page":"<PAGE>"}
```

Expect one updateProperty for System Statistics. Probe A and Probe B are replaced with plain-text runs of 12 and 13 respectively. Compare the untouched Probe note's raw content runs in both reads and confirm every row retains its ID and rank. The final reconcile reports verified at 3. Restore the original setting and record the readbacks, job IDs, initial and final hashes and any discrepancy against the deployed revision.
