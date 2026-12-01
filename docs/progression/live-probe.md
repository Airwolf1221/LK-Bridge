# Live probe steps

Run after deploying S2.1, with a write-scope bridge connection to **Arkona** and owner approval to use an isolated probe page under **[NAV] Working**. Every write below targets that page. Start with `PROGRESSION_LEDGER_FORMAT=code` and `SYSTEM_STATISTICS_GROUP_WRITE=false`. Tool examples use the project name `Arkona`; use its configured selector if it differs. Fill angle-bracketed values from the preceding tool results. Wait for queued jobs with `bridge_job_status` and check that a write reports `verified: true` before continuing.

## Select the probe page

If the owner has already supplied a probe page ID, use `get_resource` to confirm the page and its documents. Otherwise create one isolated page as follows.

```text
browse_repository_tree {"project":"Arkona","path":"[NAV] Working","depth":1}
list_templates {"project":"Arkona"}
create_resource {"project":"Arkona","name":"S2 Native Progression Probe","template":"<registered System template ID>","parent":"<Working ID>","status":"working","plainCreate":{"reason":"Owner-approved isolated S2 live probe"}}
get_resource {"project":"Arkona","resource":"<probe page ID>"}
```

Use the registered **AI Character System Build** template from the template list. Confirm the page's parent is Working and its `templateId` is the registered System template. Record the page ID. Use that same page for all steps below.

## A. Round-trip two single-block ledger events

Use the existing **System Ledger** document if the page already has one. Verify its ID in `get_resource`. If there is no ledger on a newly created page, create it with `create_document {"project":"Arkona","page":"<probe page ID>","name":"System Ledger","type":"page"}` and wait for verification. Before the first append, run the empty-ledger check below. Expect `format: code`, `valid: true`, the intended document ID, and empty `events`, `issues` and `warnings`.

```text
read_system_ledger {"project":"Arkona","resource":"<probe page ID>"}
```

Run the appends in order, waiting for the first to verify before sending the second.

```text
append_system_ledger {"project":"Arkona","resource":"<probe page ID>","event":{"eventId":"s2-probe-create","type":"core.create","kumikanDate":"Camue 1st, 4A 100","inputs":{"race":"human"},"attestations":[],"seq":"1","prevHash":null,"stateDigest":"b0b27ff8f447a418f6e6a2dd6529d2d7bbae783ab26b62950ccaa94ae8251837"}}
append_system_ledger {"project":"Arkona","resource":"<probe page ID>","event":{"eventId":"s2-probe-adult","type":"core.adulthood","kumikanDate":"Camue 1st, 4A 118","inputs":{"STR":"3","AGI":"2","END":"2","INT":"0","MND":"0"},"attestations":[{"requirement":"biological adulthood","decidedBy":"owner","evidence":["S2 probe fixture"]}],"seq":"2","prevHash":"a2744718c98c9d478b5a315bf8da21c12c7d0d50883185f345f20adf1f0bd552","stateDigest":"e6af836d8a4cb3117bd74b6bf23b181931bf9eb9014b29837c3fcfd94aeeed9f"}}
read_system_ledger {"project":"Arkona","resource":"<probe page ID>"}
read_document {"project":"Arkona","resource":"<probe page ID>","document":"System Ledger","format":"json"}
read_document {"project":"Arkona","resource":"<probe page ID>","document":"System Ledger"}
```

Both appends return `status: written` and `verified: true`. The ledger read returns `format: code`, `valid: true`, two events in sequence and empty `issues` and `warnings`. Compare both returned events with the submitted fixtures, including the second event's `prevHash`.

The raw read shows exactly two top-level blocks, each with `kind: code` and `language: json`. Each `text` starts with `{"summary":` and the remaining keys hold the canonical event. Confirm there are zero `unsupported` blocks and that Markdown shows two JSON fences. Record the returned version and the two job results. If the round trip fails, record what LegendKeeper stored. The `table` fallback is available for an empty ledger.

## B. Remove and re-add AP

```text
get_resource {"project":"Arkona","resource":"<probe page ID>"}
set_meter {"project":"Arkona","resource":"<probe page ID>","propertyId":"<System Pools property ID>","propertyVersion":"<initial propertyVersion>","edit":{"operation":"remove","itemId":"<AP item ID>"}}
get_resource {"project":"Arkona","resource":"<probe page ID>"}
set_meter {"project":"Arkona","resource":"<probe page ID>","propertyId":"<System Pools property ID>","propertyVersion":"<propertyVersion after removal>","edit":{"operation":"add","itemId":"<AP item ID>","name":"AP","position":1,"current":0,"max":1}}
get_resource {"project":"Arkona","resource":"<probe page ID>"}
```

Use AP's original zero-based order in place of `1` if its position differs. Likewise use the starting current and maximum if they differ from `0` and `1`. Confirm both writes verify. Compare AP's id, name, icon, colour, rating icon, order and values to the fresh template instance before removal. Compare every sibling item and the mode and display flags as well.

## C. Probe one whole-group write

On the dashboard Settings page, temporarily set **Write System Statistics as a group** to On. Choose two existing rows with different values from those in the call. The example uses the exact row names `Strength (STR)` and `Agility (AGI)`.

```text
get_resource {"project":"Arkona","resource":"<probe page ID>"}
lk_api_read {"project":"Arkona","operationId":"getProperty","params":{"path":{"resourceId":"<probe page ID>","propertyId":"<System Statistics property ID>"}},"detail":"full"}
set_facts {"project":"Arkona","page":"<probe page ID>","property":"System Statistics","propertyVersions":{"<System Statistics property ID>":"<propertyVersion>"},"facts":{"Strength (STR)":"12","Agility (AGI)":"13"},"lastMajorRevision":"skip","dryRun":true}
set_facts {"project":"Arkona","page":"<probe page ID>","property":"System Statistics","propertyVersions":{"<System Statistics property ID>":"<propertyVersion>"},"facts":{"Strength (STR)":"12","Agility (AGI)":"13"},"lastMajorRevision":"skip"}
get_resource {"project":"Arkona","resource":"<probe page ID>"}
lk_api_read {"project":"Arkona","operationId":"getProperty","params":{"path":{"resourceId":"<probe page ID>","propertyId":"<System Statistics property ID>"}},"detail":"full"}
bridge_journal_lookup {"project":"Arkona","jobId":"<set_facts job ID>"}
```

Use the same two test changes for the dry run and the write. The dry run lists one System Statistics write. The job verifies that the changes held, and the journal lists exactly one `updateProperty` for the group. Compare all row IDs and ranks to the first read. Compare the untouched rows’ raw content runs, including formatting, in the two full property reads. Turn the setting off after recording the result.

## D. Read Hidden with and without reveal

```text
create_document {"project":"Arkona","page":"<probe page ID>","name":"Hidden","type":"page"}
get_resource {"project":"Arkona","resource":"<probe page ID>"}
lk_api_write {"project":"Arkona","operationId":"insertBlock","params":{"path":{"resourceId":"<probe page ID>","documentId":"<Hidden document ID>"},"body":{"block":{"kind":"paragraph","content":[{"text":"S2 hidden probe marker."}]}}}}
read_document {"project":"Arkona","resource":"<probe page ID>","document":"Hidden"}
read_document {"project":"Arkona","resource":"<probe page ID>","document":"Hidden","reveal":true}
```

`get_resource` and the first read give the name and `hidden: true` with no body. The explicit reveal contains `S2 hidden probe marker.` and adds a `read_document.reveal` entry for that document. Open **Monitoring → Audit log** and filter by that action. The insert job obtains the document version and sends `If-Match` automatically.
